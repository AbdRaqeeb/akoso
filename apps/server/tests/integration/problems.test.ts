import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadProject, registerProject } from '@akoso/config';
import { newRegistry, newScheduler, runTask } from '@akoso/core';
import { nowIso, runSync } from '@akoso/shared';
import mockRunner from '../../../../adapters/runners/mock/src/index';
import { newTestServer } from '../utils/server';

let server: Awaited<ReturnType<typeof newTestServer>>;
let registry: ReturnType<typeof newRegistry>;

function sh(cwd: string, ...args: string[]) {
    const result = runSync(['git', '-C', cwd, ...args]);
    if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
}

interface ProjectOptions {
    checks?: string[];
    push?: boolean;
}

function addRepo(name: string, opts: ProjectOptions = {}): string {
    const repo = join(server.dir, 'repos', name);
    mkdirSync(join(repo, '.akoso'), { recursive: true });
    sh(server.dir, 'init', '-q', '-b', 'main', repo);
    sh(repo, 'config', 'user.email', 'test@example.com');
    sh(repo, 'config', 'user.name', 'Test');
    writeFileSync(join(repo, 'README.md'), '# app\n');
    const config = {
        project: name,
        base_branch: 'main',
        worktree_root: join(server.dir, 'worktrees', name),
        tasks: { source: 'native', file: '' },
        agents: {
            builder: { runner: 'mock', model: '', timeout_min: 1 },
            verifier: { runner: 'mock', model: '', timeout_min: 1 },
            researcher: { runner: 'mock', model: '', timeout_min: 1 },
        },
        commands: {
            setup: [],
            checks: opts.checks ?? ['test -f README.md'],
            pre_merge: [],
            check_timeout_min: 1,
        },
        limits: { fix_rounds: 0, auto_merge: false, requeue_attempts: 0 },
        isolation: { env_script: '' },
        push: { enabled: opts.push === true, remote: 'origin', branch: '', no_verify: true },
    };
    writeFileSync(join(repo, '.akoso', 'config.json'), `${JSON.stringify(config, null, 4)}\n`);
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-q', '-m', 'init');
    registerProject(server.db, repo, name);
    return repo;
}

function pipelineFor(name: string) {
    const repo = join(server.dir, 'repos', name);
    return {
        db: server.db,
        registry,
        project: loadProject(repo),
        bus: server.application.bus,
        runsRoot: join(server.dir, 'runs', name),
    };
}

function cookieCall(cookie: string) {
    return (method: string, path: string, json?: unknown) => server.call(method, path, json, { headers: { cookie } });
}

beforeEach(async () => {
    registry = newRegistry();
    registry.registerRunner(mockRunner);
    server = await newTestServer({ registry });
});

afterEach(() => {
    delete process.env.AKOSO_MOCK_ASK;
    server.close();
    rmSync(server.dir, { recursive: true, force: true });
});

describe('problems API', () => {
    test('lists only visible projects, hides other projects with 404, and shows detail sections', async () => {
        const alpha = addRepo('alpha');
        const beta = addRepo('beta');
        writeFileSync(join(alpha, 'README.md'), '# alpha dirty\n');
        writeFileSync(join(beta, 'README.md'), '# beta dirty\n');

        const betaUser = await server.createUser({
            name: 'Bea',
            email: 'bea@example.com',
            project: { name: 'beta', role: 'viewer' },
        });
        const outsider = await server.createUser({ name: 'Otis', email: 'otis@example.com' });
        const asBea = cookieCall(betaUser.cookie);
        const asOutsider = cookieCall(outsider.cookie);

        expect((await asBea('GET', '/api/problems?project=alpha')).status).toBe(404);
        expect((await asBea('GET', '/api/problems/alpha:__base__')).status).toBe(404);
        expect((await asOutsider('GET', '/api/problems?project=beta')).status).toBe(404);
        expect((await asOutsider('GET', '/api/problems/beta:__base__')).status).toBe(404);

        const list = await asBea('GET', '/api/problems');
        expect(list.status).toBe(200);
        expect(list.body.data.map((p: { id: string }) => p.id)).toEqual(['beta:__base__']);

        const detail = await asBea('GET', '/api/problems/beta:__base__');
        expect(detail.status).toBe(200);
        expect(detail.body.data).toMatchObject({ kind: 'dirty-base', primary: 'commit-base' });
        expect(
            detail.body.data.sections.find((s: { label: string }) => s.label === 'Changed files in the main checkout')
                ?.text
        ).toContain('README.md');

        // A viewer sees problems but cannot run mutating actions; the server enforces it.
        const denied = await asBea('POST', '/api/problems/beta:__base__/action', { action: 'stash' });
        expect(denied.status).toBe(403);
        expect((await asOutsider('POST', '/api/problems/beta:__base__/action', { action: 'stash' })).status).toBe(404);

        // Stash and commit-base are real git actions in the main checkout.
        const stashed = await server.call('POST', '/api/problems/alpha:__base__/action', { action: 'stash' });
        expect(stashed.status).toBe(200);
        expect(sh(alpha, 'stash', 'list')).toContain('Akoso: stash main checkout changes');
        expect(
            (await server.call('GET', '/api/problems?project=alpha')).body.data.some(
                (p: { kind: string }) => p.kind === 'dirty-base'
            )
        ).toBe(false);

        expect(
            (await server.call('POST', '/api/problems/beta:__base__/action', { action: 'commit-base' })).status
        ).toBe(200);
        expect(sh(beta, 'status', '--porcelain')).toBe('');
    });

    test('detail includes failing check logs, and agent-fix resumes the mock run with the evidence note', async () => {
        addRepo('app', { checks: ['echo "boom failure line" && false'] });
        server.repo.issue.create({ project: 'app', key: 'M1.1', title: 'Login form', status: 'todo' });
        const run = await runTask(pipelineFor('app'), 'M1.1', { stopAfterChecks: true, maxFixRounds: 0 });
        expect(run.state).toBe('needs-human');

        const list = await server.call('GET', '/api/problems?project=app');
        expect(list.status).toBe(200);
        const problem = (list.body.data as { id: string; kind: string; primary: string }[]).find(
            (p) => p.kind === 'checks-failed'
        );
        expect(problem).toMatchObject({ id: 'app:M1.1', primary: 'agent-fix' });

        const detail = await server.call('GET', '/api/problems/app:M1.1');
        expect(detail.status).toBe(200);
        expect(detail.body.data.labels['agent-fix']).toBe('Let the agent fix it');
        expect(
            detail.body.data.sections.find((s: { label: string }) => s.label.startsWith('Failing check:'))?.text
        ).toContain('boom failure line');

        const started = await server.call('POST', '/api/problems/app:M1.1/action', { action: 'agent-fix' });
        expect(started.status).toBe(202);
        expect(started.body.data).toEqual({ ok: true, action: 'agent-fix' });

        let latest = server.repo.run.list({ project: 'app', task: 'M1.1', limit: 1 })[0];
        for (let i = 0; i < 400; i++) {
            latest = server.repo.run.list({ project: 'app', task: 'M1.1', limit: 1 })[0];
            if (
                latest &&
                Number(latest.data.resume_count ?? 0) >= 1 &&
                !['queued', 'briefing', 'building', 'checking', 'verifying', 'fixing'].includes(latest.state)
            ) {
                break;
            }
            await Bun.sleep(25);
        }
        expect(Number(latest?.data.resume_count ?? 0)).toBeGreaterThanOrEqual(1);
        expect(['needs-human', 'failed'].includes(String(latest?.state))).toBe(true);
        const brief = readFileSync(join(latest?.artifactDir as string, 'brief.md'), 'utf8');
        expect(brief).toContain('These checks fail on the branch');
        expect(brief).toContain('boom failure line');
    });

    test('question problem lists, shows detail, enforces access and answer posts a human reply and resumes', async () => {
        addRepo('app');
        server.repo.issue.create({ project: 'app', key: 'M1.1', title: 'Login form', status: 'todo' });
        process.env.AKOSO_MOCK_ASK = '1';
        const waiting = await runTask(pipelineFor('app'), 'M1.1', { stopAfterChecks: true });
        delete process.env.AKOSO_MOCK_ASK;
        expect(waiting).toMatchObject({ state: 'waiting', step: 'question' });
        const sessionId = String(waiting.data.session_id ?? '');
        expect(sessionId).toMatch(/^mock-/);

        const viewer = await server.createUser({
            name: 'Vera',
            email: 'vera@example.com',
            project: { name: 'app', role: 'viewer' },
        });
        const asViewer = cookieCall(viewer.cookie);
        expect((await asViewer('GET', '/api/problems/app:M1.1')).status).toBe(200);
        const denied = await asViewer('POST', '/api/problems/app:M1.1/action', {
            action: 'answer',
            message: 'nope',
        });
        expect(denied.status).toBe(403);

        const list = await server.call('GET', '/api/problems?project=app');
        const problem = (list.body.data as { id: string; kind: string; primary: string; question?: string }[]).find(
            (item) => item.id === 'app:M1.1'
        );
        expect(problem).toMatchObject({
            id: 'app:M1.1',
            kind: 'question',
            primary: 'answer',
            question: 'Mock question for M1.1: how should I proceed?',
        });
        const detail = await server.call('GET', '/api/problems/app:M1.1');
        expect(detail.body.data.labels.answer).toBe('Answer and send back');
        expect(detail.body.data.sections.find((s: { label: string }) => s.label === 'Question')?.text).toBe(
            'Mock question for M1.1: how should I proceed?'
        );

        const answered = await server.call('POST', '/api/problems/app:M1.1/action', {
            action: 'answer',
            message: 'Use option B.',
        });
        expect(answered.status).toBe(202);
        expect(answered.body.data).toEqual({ ok: true, action: 'answer' });

        let latest = server.repo.run.list({ project: 'app', task: 'M1.1', limit: 1 })[0];
        for (let i = 0; i < 400; i++) {
            latest = server.repo.run.list({ project: 'app', task: 'M1.1', limit: 1 })[0];
            if (latest && ['passed', 'merged', 'failed', 'needs-human'].includes(latest.state)) break;
            await Bun.sleep(25);
        }
        expect(latest?.id).toBe(waiting.id);
        expect(latest?.state).toBe('passed');
        expect(latest?.data.session_id).toBe(sessionId);
        expect(Number(latest?.data.resume_count ?? 0)).toBeGreaterThanOrEqual(1);
        expect(latest?.data.question).toBeNull();
        const comments = server.application.services.issue.comments('app', 'M1.1');
        expect(comments.some((c) => c.authorKind === 'human' && c.body === 'Use option B.')).toBe(true);
        expect(server.application.services.issue.require('app', 'M1.1').status).toBe('in_review');
        const mockFile = readFileSync(join(latest?.worktree as string, 'akoso-mock', 'm1.1.md'), 'utf8');
        expect(mockFile).toContain('A person answered: Use option B.');
    });

    test('a comment endpoint reply wakes a waiting run via the scheduler', async () => {
        addRepo('app');
        server.repo.issue.create({ project: 'app', key: 'M1.1', title: 'Login form', status: 'todo' });
        process.env.AKOSO_MOCK_ASK = '1';
        const waiting = await runTask(pipelineFor('app'), 'M1.1', { stopAfterChecks: true });
        delete process.env.AKOSO_MOCK_ASK;
        const sessionId = String(waiting.data.session_id ?? '');

        const posted = await server.call('POST', '/api/projects/app/issues/M1.1/comments', {
            body: 'Use option C.',
        });
        expect(posted.status).toBe(201);
        expect(posted.body.data).toMatchObject({ authorKind: 'human', body: 'Use option C.' });

        const scheduler = newScheduler(() => pipelineFor('app'), { once: true, intervalMs: 5 });
        try {
            await scheduler.run();
        } finally {
            await scheduler.shutdown();
        }
        const latest = server.repo.run.list({ project: 'app', task: 'M1.1', limit: 1 })[0];
        expect(latest?.id).toBe(waiting.id);
        expect(latest?.state).toBe('passed');
        expect(latest?.data.session_id).toBe(sessionId);
        expect(server.application.services.issue.require('app', 'M1.1').status).toBe('in_review');
        const mockFile = readFileSync(join(latest?.worktree as string, 'akoso-mock', 'm1.1.md'), 'utf8');
        expect(mockFile).toContain('A person answered: Use option C.');
    });

    test('unblock clears the issue block and the run give-up marker; the issue route does too', async () => {
        addRepo('app');
        const issue = server.repo.issue.create({ project: 'app', key: 'B1', title: 'Blocked task' });
        server.application.services.issue.update('app', issue.key, {
            status: 'blocked',
            blockedReason: 'automatic retries exhausted',
            blockedAt: nowIso(),
        });
        const run = server.repo.run.create({
            project: 'app',
            task: 'B1',
            state: 'needs-human',
            step: 'builder failed',
            data: { gave_up: true, gave_up_reason: 'automatic retries exhausted', gave_up_at: nowIso() },
            artifactDir: server.dir,
        });

        const problems = await server.call('GET', '/api/problems?project=app');
        expect(
            (problems.body.data as { id: string; actions: string[] }[]).find((p) => p.id === 'app:B1')?.actions
        ).toContain('unblock');

        const res = await server.call('POST', '/api/problems/app:B1/action', { action: 'unblock' });
        expect(res.status).toBe(200);
        const after = server.application.services.issue.require('app', 'B1');
        expect(after).toMatchObject({ status: 'todo', blockedReason: null, blockedAt: null });
        const afterRun = server.repo.run.get(run.id);
        expect(afterRun?.data.gave_up).toBeNull();
        expect(afterRun?.data.gave_up_reason).toBeNull();

        const second = server.repo.issue.create({ project: 'app', key: 'B2', title: 'Blocked again' });
        server.application.services.issue.update('app', second.key, {
            status: 'blocked',
            blockedReason: 'Waiting for API key',
            blockedAt: nowIso(),
        });
        const viaIssue = await server.call('POST', '/api/projects/app/issues/B2/unblock');
        expect(viaIssue.status).toBe(200);
        expect(viaIssue.body.data).toMatchObject({ status: 'todo', blockedReason: null, blockedAt: null });
    });

    test('push action retries the push and updates push state', async () => {
        addRepo('pusher', { push: true });
        mkdirSync(join(server.dir, 'runs', 'pusher'), { recursive: true });
        writeFileSync(
            join(server.dir, 'runs', 'pusher', 'push.json'),
            JSON.stringify({
                enabled: true,
                ok: false,
                pushed: false,
                remote: 'origin',
                branch: 'main',
                checked: '2026-01-01T00:00:00+00:00',
                error: 'remote origin is not configured',
            })
        );

        const list = await server.call('GET', '/api/problems?project=pusher');
        expect((list.body.data as { kind: string }[]).some((p) => p.kind === 'push-failed')).toBe(true);
        const res = await server.call('POST', '/api/problems/pusher:__push__/action', { action: 'push' });
        expect(res.status).toBe(202);
        for (let i = 0; i < 100; i++) {
            const state = JSON.parse(readFileSync(join(server.dir, 'runs', 'pusher', 'push.json'), 'utf8')) as {
                checked: string;
            };
            if (state.checked !== '2026-01-01T00:00:00+00:00') break;
            await Bun.sleep(25);
        }
        const state = JSON.parse(readFileSync(join(server.dir, 'runs', 'pusher', 'push.json'), 'utf8')) as {
            checked: string;
            ok: boolean;
            error: string;
        };
        expect(state.checked).not.toBe('2026-01-01T00:00:00+00:00');
        expect(state.ok).toBe(false);
        expect(state.error).toContain('remote origin is not configured');
    });
});
