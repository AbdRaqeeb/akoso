import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { initProject, loadProject, type ResolvedProject } from '@akoso/config';
import { type Database, openDb } from '@akoso/db';
import { addWorktree, branchExists, git, worktreeExists } from '@akoso/git';
import mockRunner from '@akoso/runner-mock';
import { isAppError, runSync } from '@akoso/shared';
import markdownSource from '@akoso/source-markdown';
import {
    cleanTask,
    integrationGate,
    isTransient,
    mergeTask,
    newAgentTools,
    newEventBus,
    newGoalServiceFromDb,
    newIssueServiceFromDb,
    newRegistry,
    newRunRepository,
    type PipelineContext,
    parseVerify,
    readEvents,
    runTask,
    syncSource,
    verifyTask,
} from '../src';

const PLAN = `# Plan

- [ ] **M1.1 Login form** — email and password
  - Accept: a user can sign in
- [ ] **M1.2 Research the vendor for payments**
- [ ] **M1.3 Profile page**
`;

let root: string;
let saved: NodeJS.ProcessEnv;
let db: Database;
let repo: string;
let project: ResolvedProject;
let ctx: PipelineContext;
let moves: string[];

function sh(cwd: string, ...args: string[]) {
    const r = runSync(['git', '-C', cwd, ...args]);
    if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
}

beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'akoso-pipe-'));
    saved = { ...process.env };
    process.env.XDG_CONFIG_HOME = join(root, 'config');
    process.env.XDG_DATA_HOME = join(root, 'data');
    process.env.LOCALAPPDATA = join(root, 'local');
    delete process.env.AKOSO_MOCK_FAIL_FIRST;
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

    const registry = newRegistry();
    registry.registerRunner(mockRunner);
    registry.registerSource(markdownSource);
    const bus = newEventBus();
    moves = [];
    bus.on('issue.status_changed', (e) => {
        moves.push(`${e.key}:${e.to}`);
    });
    ctx = { db, registry, project, bus, runsRoot: join(root, 'runs') };
    await syncSource(db, newIssueServiceFromDb({ DB: db }), 'app', markdownSource, {
        repo,
        options: { ...project.tasks },
    });
});

afterEach(() => {
    db.close(true);
    process.env = saved;
    rmSync(root, { recursive: true, force: true });
});

describe('a task from todo to done', () => {
    test('build, check, verify, merge, tick the plan; the card moves across the board', async () => {
        const run = await runTask(ctx, 'M1.1', { autoMerge: true });
        expect(run.state).toBe('merged');
        const issue = newIssueServiceFromDb({ DB: db }).require('app', 'M1.1');
        expect(issue.status).toBe('done');
        expect(issue.lockedBy).toBeNull();
        // The card went through the columns in order.
        expect(moves.filter((m) => m.startsWith('M1.1'))).toEqual(['M1.1:in_progress', 'M1.1:in_review', 'M1.1:done']);
        // The work is on main as one squash commit, then the plan tick.
        const log = sh(repo, 'log', '--format=%s', '-3').split('\n');
        expect(log[0]).toBe('chore: mark M1.1 done');
        expect(log[1]).toBe('feat: login form (M1.1)');
        expect(existsSync(join(repo, 'akoso-mock', 'm1.1.md'))).toBe(true);
        expect(readFileSync(join(repo, 'docs', 'PLAN.md'), 'utf8')).toContain('- [x] **M1.1 Login form**');
        // Worktree and branch are gone; the main checkout is clean.
        expect(worktreeExists(repo, run.worktree as string)).toBe(false);
        expect(branchExists(repo, 'akoso/m1.1')).toBe(false);
        expect(sh(repo, 'status', '--porcelain')).toBe('');
        // The run kept its story.
        const kinds = readEvents(run.artifactDir as string).map((e) => `${e.actor}:${e.kind}`);
        expect(kinds).toContain('builder:tool');
        expect(kinds).toContain('verifier:done');
        expect(existsSync(join(run.artifactDir as string, 'brief.md'))).toBe(true);
        expect(readFileSync(join(run.artifactDir as string, 'brief.md'), 'utf8')).toContain('## Why this matters');
        expect(run.data).toMatchObject({ verdict: 'PASS', round: 1, merge: { ticked: true, pushed: false } });
        // The thread says what happened.
        expect(newIssueServiceFromDb({ DB: db }).comments('app', 'M1.1').at(-1)?.body).toContain('Merged into `main`');
    });

    test('a failed verification goes back to the builder, then passes', async () => {
        process.env.AKOSO_MOCK_FAIL_FIRST = '1';
        const run = await runTask(ctx, 'M1.1');
        expect(run).toMatchObject({ state: 'passed', data: { round: 2, verdict: 'PASS' } });
        expect(newIssueServiceFromDb({ DB: db }).require('app', 'M1.1').status).toBe('in_review');
        const merged = await mergeTask(ctx, 'M1.1');
        expect(merged.state).toBe('merged');
    });

    test('the brief carries the goal chain mission → project goal → issue in Why this matters', async () => {
        const goals = newGoalServiceFromDb({ DB: db });
        const mission = goals.create({ title: 'Mission: reliable sync', body: 'Every project ships safely.' });
        const goal = goals.create({ project: 'app', title: 'Project goal: auth', body: 'Users can sign in.' });
        goals.linkIssue('app', 'M1.1', goal.id);

        const run = await runTask(ctx, 'M1.1');
        const brief = readFileSync(join(run.artifactDir as string, 'brief.md'), 'utf8');
        expect(brief).toContain('## Why this matters');
        expect(brief).toContain(`Goal chain: **${mission.title}** → **${goal.title}** → **M1.1 Login form**`);
        expect(brief).toContain('Every project ships safely.');
        expect(brief).toContain('Users can sign in.');
    });

    test('research runs first when the task asks for it, and the note is committed', async () => {
        const run = await runTask(ctx, 'M1.2');
        expect(run.state).toBe('passed');
        const note = run.data.research as string;
        expect(note).toMatch(/^docs\/research\/m1\.2-research-the-vendor/i);
        expect(sh(run.worktree as string, 'log', '--format=%s')).toContain('docs: research for M1.2');
        expect(readFileSync(join(run.artifactDir as string, 'brief.md'), 'utf8')).toContain(note);
    });

    test('checks that keep failing end in needs-human, with the reason in the thread', async () => {
        project.commands.checks = ['echo "type error in src/a.ts" && false'];
        const run = await runTask(ctx, 'M1.3', { maxFixRounds: 1 });
        expect(run).toMatchObject({ state: 'needs-human', step: 'verification failed', data: { round: 2 } });
        expect(run.data.issues).toContain('type error in src/a.ts');
        const issue = newIssueServiceFromDb({ DB: db }).require('app', 'M1.3');
        expect(issue.status).toBe('blocked');
        expect(issue.lockedBy).toBeNull();
        expect(newIssueServiceFromDb({ DB: db }).comments('app', 'M1.3').at(-1)?.body).toContain(
            'type error in src/a.ts'
        );
    });

    test('a builder that fails is reported plainly', async () => {
        ctx.registry.registerRunner({
            ...mockRunner,
            id: 'broken',
            start: () => {
                throw new Error('boom');
            },
        } as typeof mockRunner);
        project.agents.builder = { runner: 'broken', model: '', timeout_min: 1 };
        const run = await runTask(ctx, 'M1.3');
        expect(run.state).toBe('failed');
        expect(String(run.data.error)).toContain('boom');
        expect(newIssueServiceFromDb({ DB: db }).require('app', 'M1.3').status).toBe('blocked');
    });
});

describe('guards', () => {
    test('refuses a dirty main checkout, a busy worktree, and a done issue', async () => {
        writeFileSync(join(repo, 'README.md'), 'changed\n');
        await expect(runTask(ctx, 'M1.1')).rejects.toThrow(/uncommitted changes/);
        sh(repo, 'checkout', '--', 'README.md');

        await runTask(ctx, 'M1.1');
        await expect(runTask(ctx, 'M1.1')).rejects.toThrow(/already passed/);

        // --fresh starts over; clean removes everything and puts the card back.
        expect((await runTask(ctx, 'M1.1', { fresh: true })).state).toBe('passed');
        expect(cleanTask(ctx, 'M1.1')).toBe(true);
        expect(newIssueServiceFromDb({ DB: db }).require('app', 'M1.1').status).toBe('todo');
        expect(newRunRepository({ DB: db }).list({ project: 'app', task: 'M1.1', limit: 1 })[0]?.state).toBe('stopped');

        newIssueServiceFromDb({ DB: db }).setStatus('app', 'M1.3', 'done');
        try {
            await runTask(ctx, 'M1.3');
            throw new Error('expected runTask to refuse a done issue');
        } catch (error) {
            expect(isAppError(error, 'pipeline/failed')).toBe(true);
        }
    });

    test('resume continues in the existing worktree', async () => {
        project.commands.checks = ['false'];
        await runTask(ctx, 'M1.3', { maxFixRounds: 0 });
        project.commands.checks = ['true'];
        const run = await runTask(ctx, 'M1.3', { resume: true, note: 'the check is fixed now' });
        expect(run.state).toBe('passed');
        expect(readFileSync(join(run.artifactDir as string, 'brief.md'), 'utf8')).toContain(
            'Instruction: the check is fixed now'
        );
        // Both attempts' commits are on the branch.
        expect(Number(sh(run.worktree as string, 'rev-list', '--count', 'main..HEAD'))).toBeGreaterThanOrEqual(2);
    });
});

describe('steps', () => {
    test('parseVerify', () => {
        const dir = join(root, 'v');
        mkdirSync(dir);
        const write = (text: string) => {
            writeFileSync(join(dir, 'verify.md'), text);
            return parseVerify(join(dir, 'verify.md'));
        };
        expect(write('# Verify\n\nVerdict: PASS\n')).toEqual({ verdict: 'PASS', issues: 'See verify.md.' });
        expect(write('Verdict: **FAIL**\n\n## Issues\n- [minor] a\n- [blocker] src/a.ts:3 — broken\n')).toEqual({
            verdict: 'FAIL',
            issues: '- [blocker] src/a.ts:3 — broken',
        });
        expect(write('Verdict: FAIL\n\n## Issues\n\nThe login form does not submit.\n').issues).toBe(
            'The login form does not submit.'
        );
        expect(write('no verdict at all').verdict).toBe('FAIL');
        expect(parseVerify(join(dir, 'missing.md'))).toEqual({
            verdict: 'FAIL',
            issues: 'The verifier did not write verify.md.',
        });
    });

    test("the integration gate catches a branch that conflicts with today's base", async () => {
        project.commands.pre_merge = ['true'];
        const wt = join(root, 'wt');
        addWorktree(repo, wt, 'akoso/x', 'main');
        writeFileSync(join(wt, 'README.md'), '# from the branch\n');
        git(wt, 'commit', '-qam', 'branch change');
        writeFileSync(join(repo, 'README.md'), '# from main\n');
        git(repo, 'commit', '-qam', 'main change');
        const gate = await integrationGate(project, wt, join(root, 'gate'), () => {});
        expect(gate.ok).toBe(false);
        expect(gate.detail).toContain('conflicts with the current `main`');
        expect(git(wt, 'status', '--porcelain').stdout.trim()).toBe('');

        // A clean merge whose pre-merge command fails is caught too, and undone.
        git(wt, 'reset', '-q', '--hard', 'main~1');
        mkdirSync(dirname(join(wt, 'src/x.ts')), { recursive: true });
        writeFileSync(join(wt, 'src/x.ts'), 'x\n');
        git(wt, 'add', '.');
        git(wt, 'commit', '-qm', 'other change');
        project.commands.pre_merge = ['echo broken on base && false'];
        const failing = await integrationGate(project, wt, join(root, 'gate2'), () => {});
        expect(failing.ok).toBe(false);
        expect(failing.detail).toContain('broken on base');
        expect(git(wt, 'status', '--porcelain').stdout.trim()).toBe('');
    });
});

describe('resume and failure kinds', () => {
    test('resume continues the same run, with its round and open findings', async () => {
        project.commands.checks = ['echo "lint: unused import in src/a.ts" && false'];
        const first = await runTask(ctx, 'M1.3', { maxFixRounds: 0 });
        expect(first.state).toBe('needs-human');
        expect(first.data.round).toBe(1);

        // Record what the builder is told on the resumed run.
        const prompts: string[] = [];
        ctx.registry.registerRunner({
            ...mockRunner,
            id: 'recording',
            start: (req) => {
                prompts.push(req.prompt);
                return mockRunner.start(req);
            },
        } as typeof mockRunner);
        project.agents.builder = { runner: 'recording', model: '', timeout_min: 1 };
        project.commands.checks = ['true'];
        const resumed = await runTask(ctx, 'M1.3', { resume: true, continueRound: true, maxFixRounds: 2 });

        expect(resumed.id).toBe(first.id);
        expect(resumed.artifactDir).toBe(first.artifactDir);
        expect(resumed.state).toBe('passed');
        expect(resumed.data).toMatchObject({ resume_count: 1, round: 2 });
        expect(prompts[0]).toContain('## Fix round 2');
        expect(prompts[0]).toContain('unused import in src/a.ts');
        // One events file holds both attempts.
        const starts = readEvents(resumed.artifactDir as string).filter(
            (e) => e.actor === 'akoso' && e.kind === 'start'
        );
        expect(starts).toHaveLength(2);
    });

    test('verifyTask verifies a built run in the same row; the card is in review', async () => {
        const built = await runTask(ctx, 'M1.1', { stopAfterChecks: true });
        expect(built.state).toBe('built');
        const verified = await verifyTask(ctx, 'M1.1');
        expect(verified.id).toBe(built.id);
        expect(verified).toMatchObject({ state: 'passed', step: 'ready to merge', data: { verdict: 'PASS' } });
        expect(newIssueServiceFromDb({ DB: db }).require('app', 'M1.1').status).toBe('in_review');
        expect(newIssueServiceFromDb({ DB: db }).require('app', 'M1.1').lockedBy).toBeNull();
        expect(existsSync(join(verified.artifactDir as string, 'diff.patch'))).toBe(true);
        expect(existsSync(join(verified.artifactDir as string, 'verify.md'))).toBe(true);
        // Already passed: returned unchanged.
        expect((await verifyTask(ctx, 'M1.1')).state).toBe('passed');
    });

    test('verifyTask sends a failing verification to fixing with the mock blocker', async () => {
        const built = await runTask(ctx, 'M1.1', { stopAfterChecks: true });
        process.env.AKOSO_MOCK_FAIL_FIRST = '1';
        const failed = await verifyTask(ctx, 'M1.1');
        expect(failed.id).toBe(built.id);
        expect(failed).toMatchObject({ state: 'fixing', step: 'fix round 1', data: { verdict: 'FAIL' } });
        expect(String(failed.data.issues)).toContain('mock failure');
    });

    test('verifyTask refuses a missing or non-built run and a missing worktree', async () => {
        try {
            await verifyTask(ctx, 'M1.3');
            throw new Error('expected verifyTask to refuse a missing run');
        } catch (error) {
            expect(isAppError(error, 'pipeline/failed')).toBe(true);
        }
        const built = await runTask(ctx, 'M1.1', { stopAfterChecks: true });
        await expect(verifyTask(ctx, 'M1.3')).rejects.toThrow(/no run/);
        // A merged/done run is not built.
        const passed = await verifyTask(ctx, 'M1.1');
        expect(passed.state).toBe('passed');
        await mergeTask(ctx, 'M1.1');
        await expect(verifyTask(ctx, 'M1.1')).rejects.toThrow(/not built/);
        expect(built.state).toBe('built');
    });

    test('a quota failure is recorded as transient; a plain failure is not', async () => {
        const failing = (kind: 'quota' | 'other') =>
            ({
                ...mockRunner,
                id: `fail-${kind}`,
                start: () => {
                    const message = kind === 'quota' ? 'usage limit reached' : 'compile crashed';
                    return {
                        events: (async function* () {})(),
                        result: Promise.resolve({
                            ok: false,
                            exitCode: 1,
                            finalText: '',
                            usage: { inputTokens: 0, outputTokens: 0, cacheTokens: 0, costUsd: 0 },
                            error: { kind, message },
                        }),
                        stop() {},
                    };
                },
            }) as typeof mockRunner;
        ctx.registry.registerRunner(failing('quota'));
        ctx.registry.registerRunner(failing('other'));

        project.agents.builder = { runner: 'fail-quota', model: '', timeout_min: 1 };
        const quota = await runTask(ctx, 'M1.1');
        expect(quota.state).toBe('failed');
        expect(quota.data.error_kind).toBe('quota');
        expect(isTransient(quota)).toBe(true);

        project.agents.builder = { runner: 'fail-other', model: '', timeout_min: 1 };
        const plain = await runTask(ctx, 'M1.3');
        expect(plain.data.error_kind).toBe('other');
        expect(isTransient(plain)).toBe(false);
    });

    test('a builder that asks a question leaves the run waiting instead of failing', async () => {
        const asking = {
            ...mockRunner,
            id: 'asker',
            start(req: Parameters<typeof mockRunner.start>[0]) {
                newAgentTools({ DB: db, env: req.env }).ask('Which database should this use?');
                return {
                    events: (async function* () {})(),
                    result: Promise.resolve({
                        ok: true,
                        exitCode: 0,
                        finalText: '',
                        usage: { inputTokens: 0, outputTokens: 0, cacheTokens: 0, costUsd: 0 },
                    }),
                    stop() {},
                };
            },
        } as typeof mockRunner;
        ctx.registry.registerRunner(asking);
        project.agents.builder = { runner: 'asker', model: '', timeout_min: 1 };
        const run = await runTask(ctx, 'M1.1');
        expect(run).toMatchObject({
            state: 'waiting',
            step: 'question',
            data: { question: 'Which database should this use?' },
        });
        expect(run.data.error).toBeUndefined();
        const issues = newIssueServiceFromDb({ DB: db });
        const issue = issues.require('app', 'M1.1');
        expect(issue.status).toBe('in_review');
        expect(issue.lockedBy).toBeNull();
        expect(issues.comments('app', 'M1.1').at(-1)).toMatchObject({
            author: 'builder',
            authorKind: 'agent',
            body: 'Which database should this use?',
            runId: run.id,
        });
    });
});
