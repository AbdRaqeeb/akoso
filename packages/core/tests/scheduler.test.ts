import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunResult } from '@akoso/adapter-sdk';
import { initProject, loadProject, type ResolvedProject } from '@akoso/config';
import { type Database, openDb } from '@akoso/db';
import { addWorktree, branchFor, git, rev, worktreeExists } from '@akoso/git';
import mockRunner from '@akoso/runner-mock';
import { runSync } from '@akoso/shared';
import markdownSource from '@akoso/source-markdown';
import {
    newEventBus,
    newIssueServiceFromDb,
    newRegistry,
    newRunRepository,
    newScheduler,
    type PipelineContext,
    type Run,
    type Scheduler,
    syncSource,
    worktreeFor,
} from '../src';

const PLAN = `# Plan

- [ ] **M1.1 Login form** — email and password
  - Accept: a user can sign in
- [ ] **M1.2 Profile page**
- [ ] **M1.3 Settings page**
`;

let root: string;
let saved: NodeJS.ProcessEnv;
let db: Database;
let repo: string;
let project: ResolvedProject;
let ctx: PipelineContext;
let runsRoot: string;

function sh(cwd: string, ...args: string[]) {
    const r = runSync(['git', '-C', cwd, ...args]);
    if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
}

beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'akoso-sched-'));
    saved = { ...process.env };
    process.env.XDG_CONFIG_HOME = join(root, 'config');
    process.env.XDG_DATA_HOME = join(root, 'data');
    process.env.LOCALAPPDATA = join(root, 'local');
    delete process.env.AKOSO_MOCK_FAIL_FIRST;
    delete process.env.AKOSO_MOCK_DELAY;
    delete process.env.AKOSO_MOCK_ASK;
    db = openDb(join(root, 'a.db'));

    repo = join(root, 'app');
    mkdirSync(join(repo, 'docs'), { recursive: true });
    sh(root, 'init', '-q', '-b', 'main', repo);
    sh(repo, 'config', 'user.email', 't@example.com');
    sh(repo, 'config', 'user.name', 't');
    writeFileSync(join(repo, 'README.md'), '# app\n');
    writeFileSync(join(repo, 'docs', 'PLAN.md'), PLAN);
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-q', '-m', 'init');
    initProject(db, repo, 'app');
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-q', '-m', 'akoso config');

    project = loadProject(repo);
    project.tasks.source = 'markdown';
    project.tasks.file = 'docs/PLAN.md';
    project.tasks.id_regex = 'M\\d+\\.\\d+';
    for (const role of ['builder', 'verifier', 'researcher']) {
        project.agents[role] = { runner: 'mock', model: '', timeout_min: 1 };
    }
    project.commands.checks = ['test -f README.md'];
    project.commands.setup = [];
    project.limits.autopilot = true;
    project.limits.auto_merge = true;
    project.limits.builders = 2;
    project.limits.verifiers = 2;
    project.limits.requeue_attempts = 2;

    const registry = newRegistry();
    registry.registerRunner(mockRunner);
    registry.registerSource(markdownSource);
    runsRoot = join(root, 'runs');
    ctx = { db, registry, project, bus: newEventBus(), runsRoot };
    await syncSource(db, newIssueServiceFromDb({ DB: db }), 'app', markdownSource, {
        repo,
        options: { ...project.tasks },
    });
});

/** Schedulers made by a test; afterEach waits for them before closing the database. */
let schedulers: Scheduler[] = [];
const track = (s: Scheduler) => {
    schedulers.push(s);
    return s;
};

afterEach(async () => {
    await Promise.all(schedulers.map((s) => s.shutdown()));
    schedulers = [];
    db.close(true);
    process.env = saved;
    rmSync(root, { recursive: true, force: true });
});

const latest = (task: string): Run => newRunRepository({ DB: db }).list({ project: 'app', task, limit: 1 })[0] as Run;

const failed = (kind: 'quota' | 'other', message: string) =>
    ({
        ...mockRunner,
        id: `fail-${kind}`,
        start: () => ({
            events: (async function* () {})(),
            result: Promise.resolve({
                ok: false,
                exitCode: 1,
                finalText: '',
                usage: { inputTokens: 0, outputTokens: 0, cacheTokens: 0, costUsd: 0 },
                error: { kind, message },
            }),
            stop() {},
        }),
    }) as typeof mockRunner;

describe('scheduler', () => {
    test('once with autopilot and auto_merge merges a 3-task plan and ticks it', async () => {
        const scheduler = track(newScheduler(() => ctx, { once: true, intervalMs: 5 }));
        await scheduler.run();
        for (const key of ['M1.1', 'M1.2', 'M1.3']) {
            expect(latest(key).state).toBe('merged');
            expect(newIssueServiceFromDb({ DB: db }).require('app', key).status).toBe('done');
        }
        const plan = readFileSync(join(repo, 'docs', 'PLAN.md'), 'utf8');
        expect(plan).toContain('- [x] **M1.1 Login form**');
        expect(plan).toContain('- [x] **M1.2 Profile page**');
        expect(plan).toContain('- [x] **M1.3 Settings page**');
        expect(sh(repo, 'status', '--porcelain')).toBe('');
    });

    test('builders never run more than the configured number of lanes', async () => {
        let active = 0;
        let max = 0;
        ctx.registry.registerRunner({
            ...mockRunner,
            id: 'counting',
            start: (req) => {
                if (req.role === 'builder') {
                    active++;
                    max = Math.max(max, active);
                }
                const handle = mockRunner.start(req);
                return {
                    ...handle,
                    result: handle.result.finally(() => {
                        if (req.role === 'builder') active--;
                    }),
                };
            },
        } as typeof mockRunner);
        for (const role of ['builder', 'verifier', 'researcher']) {
            project.agents[role] = { runner: 'counting', model: '', timeout_min: 1 };
        }
        project.limits.builders = 2;
        const scheduler = track(newScheduler(() => ctx, { once: true, intervalMs: 5 }));
        await scheduler.run();
        expect(max).toBe(2);
        expect(active).toBe(0);
    });

    test('recovers a dead build and a stale merge after a restart', async () => {
        const baseSha = rev(repo);
        const wt1 = worktreeFor(project, 'M1.1');
        addWorktree(repo, wt1, branchFor('M1.1'), 'main');
        const dir1 = join(runsRoot, 'app', 'm1.1', '1');
        mkdirSync(dir1, { recursive: true });
        writeFileSync(join(dir1, 'events.ndjson'), '');
        newRunRepository({ DB: db }).create({
            project: 'app',
            task: 'M1.1',
            state: 'building',
            step: 'builder round 1',
            branch: branchFor('M1.1'),
            worktree: wt1,
            artifactDir: dir1,
            data: { pid: 999999, round: 1, base_sha: baseSha, verdict: null },
        });

        const wt2 = worktreeFor(project, 'M1.2');
        addWorktree(repo, wt2, branchFor('M1.2'), 'main');
        writeFileSync(join(wt2, 'profile.txt'), 'profile\n');
        git(wt2, 'add', '.');
        git(wt2, 'commit', '-qm', 'profile page');
        const dir2 = join(runsRoot, 'app', 'm1.2', '2');
        mkdirSync(dir2, { recursive: true });
        writeFileSync(join(dir2, 'events.ndjson'), '');
        newRunRepository({ DB: db }).create({
            project: 'app',
            task: 'M1.2',
            state: 'merging',
            step: 'squash merge',
            branch: branchFor('M1.2'),
            worktree: wt2,
            artifactDir: dir2,
            data: { pid: 999999, round: 1, base_sha: baseSha, verdict: 'PASS' },
        });
        mkdirSync(runsRoot, { recursive: true });
        writeFileSync(join(runsRoot, 'merge.lock'), JSON.stringify({ pid: 999999, task: 'M1.2' }));
        writeFileSync(join(repo, 'README.md'), '# dirty main\n');

        const scheduler = track(newScheduler(() => ctx, { once: true, intervalMs: 5 }));
        await scheduler.tick();
        expect(latest('M1.1').state).toBe('fixing');
        expect(latest('M1.2').state).toBe('passed');
        expect(sh(repo, 'status', '--porcelain')).toBe('');
        expect(existsSync(join(runsRoot, 'merge.lock'))).toBe(false);

        await scheduler.run();
        expect(latest('M1.1').state).toBe('merged');
        expect(latest('M1.2').state).toBe('merged');
        expect(sh(repo, 'status', '--porcelain')).toBe('');
        expect(worktreeExists(repo, wt1)).toBe(false);
        expect(worktreeExists(repo, wt2)).toBe(false);
    });

    test('a transient failure rotates to the next fallback and passes', async () => {
        ctx.registry.registerRunner(failed('quota', 'usage limit reached'));
        for (const role of ['builder', 'verifier', 'researcher']) {
            project.agents[role] = { runner: 'fail-quota', model: '', timeout_min: 1 };
        }
        project.fallbacks = [{ runner: 'mock', model: '' }];
        project.limits.auto_merge = false;
        const scheduler = track(newScheduler(() => ctx, { once: true, intervalMs: 5 }));
        await scheduler.run();
        const run = latest('M1.1');
        expect(run.state).toBe('passed');
        expect(run.data.rotation).toBe(0);
        expect(run.data.overrides).toMatchObject({
            builder: { runner: 'mock' },
            verifier: { runner: 'mock' },
            researcher: { runner: 'mock' },
        });
    });

    test('with no fallbacks a transient failure waits about 15 minutes', async () => {
        ctx.registry.registerRunner(failed('quota', 'usage limit reached'));
        for (const role of ['builder', 'verifier', 'researcher']) {
            project.agents[role] = { runner: 'fail-quota', model: '', timeout_min: 1 };
        }
        project.fallbacks = [];
        const before = Date.now() / 1000;
        const scheduler = track(newScheduler(() => ctx, { once: true, intervalMs: 5 }));
        await scheduler.run();
        const run = latest('M1.1');
        expect(run.state).toBe('fixing');
        expect(run.step).toBe('waiting for model quota');
        expect(run.data.rotation).toBeNull();
        const retryAt = Date.parse(String(run.data.retry_after)) / 1000;
        expect(retryAt - before).toBeGreaterThan(850);
        expect(retryAt - before).toBeLessThan(950);
    });

    test('a mock ask posts a question, waits, then a human reply resumes the same session and passes', async () => {
        process.env.AKOSO_MOCK_ASK = '1';
        project.limits.auto_merge = false;
        project.limits.builders = 1;
        project.limits.verifiers = 1;
        const scheduler = track(newScheduler(() => ctx, { intervalMs: 5 }));
        await scheduler.tick();
        for (let i = 0; i < 400 && latest('M1.1').state !== 'waiting'; i++) {
            await Bun.sleep(10);
            await scheduler.tick();
        }
        const waiting = latest('M1.1');
        expect(waiting).toMatchObject({ state: 'waiting', step: 'question' });
        expect(waiting.data.question).toBe('Mock question for M1.1: how should I proceed?');
        expect(typeof waiting.data.question_at).toBe('string');
        const sessionId = String(waiting.data.session_id ?? '');
        expect(sessionId).toMatch(/^mock-/);
        expect(waiting.data.builder_session).toBe(sessionId);

        const issues = newIssueServiceFromDb({ DB: db });
        const issue = issues.require('app', 'M1.1');
        expect(issue.status).toBe('in_review');
        expect(issue.lockedBy).toBeNull();
        expect(issues.comments('app', 'M1.1').at(-1)).toMatchObject({
            author: 'builder',
            authorKind: 'agent',
            body: 'Mock question for M1.1: how should I proceed?',
            runId: waiting.id,
        });

        delete process.env.AKOSO_MOCK_ASK;
        issues.comment('app', 'M1.1', { author: 'Ada', authorKind: 'human', body: 'Use option B.' });
        for (let i = 0; i < 600; i++) {
            await scheduler.tick();
            const state = latest('M1.1').state;
            if (state === 'passed' || state === 'failed' || state === 'needs-human') break;
            await Bun.sleep(10);
        }
        const finished = latest('M1.1');
        expect(finished.id).toBe(waiting.id);
        expect(finished.worktree).toBe(waiting.worktree);
        expect(finished.state).toBe('passed');
        expect(finished.data.session_id).toBe(sessionId);
        expect(finished.data.builder_session).toBe(sessionId);
        expect(finished.data.question).toBeNull();
        expect(Number(finished.data.resume_count ?? 0)).toBeGreaterThanOrEqual(1);
        const after = issues.require('app', 'M1.1');
        expect(after.status).toBe('in_review');
        expect(after.blockedReason).toBeNull();
        const mockFile = readFileSync(join(finished.worktree as string, 'akoso-mock', 'm1.1.md'), 'utf8');
        expect(mockFile).toContain('A person answered: Use option B.');
        expect(newRunRepository({ DB: db }).list({ project: 'app', task: 'M1.1' })).toHaveLength(1);
        expect(finished.data.resume_count).toBe(1);
        scheduler.stop();
    });

    test('a stalled lane is aborted and counts as the first failure', async () => {
        ctx.registry.registerRunner({
            ...mockRunner,
            id: 'sleepy',
            start: (req) => {
                let wake: ((result: RunResult) => void) | undefined;
                const result = new Promise<RunResult>((resolve) => {
                    wake = resolve;
                    const timer = setTimeout(
                        () =>
                            resolve({
                                ok: true,
                                exitCode: 0,
                                finalText: '',
                                usage: { inputTokens: 0, outputTokens: 0, cacheTokens: 0, costUsd: 0 },
                            }),
                        5000
                    );
                    req.signal?.addEventListener(
                        'abort',
                        () => {
                            clearTimeout(timer);
                            resolve({
                                ok: false,
                                exitCode: -9,
                                finalText: '',
                                usage: { inputTokens: 0, outputTokens: 0, cacheTokens: 0, costUsd: 0 },
                                error: { kind: 'stopped', message: 'stopped' },
                            });
                        },
                        { once: true }
                    );
                });
                return {
                    events: (async function* () {})(),
                    result,
                    stop: () =>
                        wake?.({
                            ok: false,
                            exitCode: -9,
                            finalText: '',
                            usage: { inputTokens: 0, outputTokens: 0, cacheTokens: 0, costUsd: 0 },
                            error: { kind: 'stopped', message: 'stopped' },
                        }),
                };
            },
        } as typeof mockRunner);
        for (const role of ['builder', 'verifier', 'researcher']) {
            project.agents[role] = { runner: 'sleepy', model: '', timeout_min: 1 };
        }
        const scheduler = track(newScheduler(() => ctx, { stallMs: 200, intervalMs: 10 }));
        await scheduler.tick();
        expect(latest('M1.1').state).toBe('building');
        await Bun.sleep(300);
        await scheduler.tick();
        for (let i = 0; i < 40 && latest('M1.1').state !== 'fixing'; i++) {
            await Bun.sleep(10);
            await scheduler.tick();
        }
        const run = latest('M1.1');
        expect(run.state).toBe('fixing');
        expect(String(run.data.error)).toContain('no activity for 20 minutes');
        expect(run.data.build_failures).toBe(1);
        scheduler.stop();
    });
});
