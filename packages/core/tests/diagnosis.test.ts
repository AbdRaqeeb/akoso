import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunResult } from '@akoso/adapter-sdk';
import { initProject, loadProject, type ResolvedProject } from '@akoso/config';
import { type Database, openDb } from '@akoso/db';
import mockRunner from '@akoso/runner-mock';
import { runSync } from '@akoso/shared';
import markdownSource from '@akoso/source-markdown';
import {
    agentFixNote,
    diagnoseAll,
    diagnoseProject,
    getProblem,
    mergeTask,
    newEventBus,
    newIssueServiceFromDb,
    newRegistry,
    newRunRepository,
    newScheduler,
    type PipelineContext,
    problemDetail,
    type Run,
    runTask,
    type Scheduler,
    syncSource,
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

const schedulers: Scheduler[] = [];
const track = (scheduler: Scheduler) => {
    schedulers.push(scheduler);
    return scheduler;
};

beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'akoso-diag-'));
    saved = { ...process.env };
    process.env.XDG_CONFIG_HOME = join(root, 'config');
    process.env.XDG_DATA_HOME = join(root, 'data');
    process.env.LOCALAPPDATA = join(root, 'local');
    delete process.env.AKOSO_MOCK_FAIL_FIRST;
    delete process.env.AKOSO_MOCK_DELAY;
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
    project.commands.pre_merge = [];
    project.limits.auto_merge = false;
    project.limits.fix_rounds = 2;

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

afterEach(async () => {
    await Promise.all(schedulers.map((scheduler) => scheduler.shutdown()));
    schedulers.length = 0;
    db.close(true);
    process.env = saved;
    rmSync(root, { recursive: true, force: true });
});

const latest = (task: string): Run => newRunRepository({ DB: db }).list({ project: 'app', task, limit: 1 })[0] as Run;

const diagnose = (extra: Partial<Parameters<typeof diagnoseProject>[0]> = {}) =>
    diagnoseProject({ db, project, runsRoot, ...extra });

function must<T>(value: T | undefined | null, label: string): T {
    if (value === undefined || value === null) throw new Error(`missing ${label}`);
    return value;
}

type Failure = { kind: 'quota' | 'rate_limit' | 'other' | 'missing_cli'; message: string };
const failingRunner = (id: string, failure: Failure) =>
    ({
        ...mockRunner,
        id,
        start: () => ({
            events: (async function* () {})(),
            result: Promise.resolve({
                ok: false,
                exitCode: 1,
                finalText: '',
                usage: { inputTokens: 0, outputTokens: 0, cacheTokens: 0, costUsd: 0 },
                error: { kind: failure.kind, message: failure.message },
            }),
            stop() {},
        }),
    }) as typeof mockRunner;

/** A runner whose result stays pending until the run is aborted. */
const hangingRunner = (id: string, started?: () => void) =>
    ({
        ...mockRunner,
        id,
        start: (req) => {
            started?.();
            let resolveResult: ((result: RunResult) => void) | undefined;
            const result = new Promise<RunResult>((resolve) => {
                resolveResult = resolve;
                req.signal?.addEventListener(
                    'abort',
                    () =>
                        resolve({
                            ok: false,
                            exitCode: -9,
                            finalText: '',
                            usage: { inputTokens: 0, outputTokens: 0, cacheTokens: 0, costUsd: 0 },
                            error: { kind: 'stopped', message: 'stopped' },
                        }),
                    { once: true }
                );
            });
            return {
                events: (async function* () {})(),
                result,
                stop: () =>
                    resolveResult?.({
                        ok: false,
                        exitCode: -9,
                        finalText: '',
                        usage: { inputTokens: 0, outputTokens: 0, cacheTokens: 0, costUsd: 0 },
                        error: { kind: 'stopped', message: 'stopped' },
                    }),
            };
        },
    }) as typeof mockRunner;

describe('problem kinds', () => {
    test('checks-failed: failing project checks carry the log and an agent fix note', async () => {
        project.commands.checks = ['echo "type error in src/a.ts" && false'];
        const run = await runTask(ctx, 'M1.3', { maxFixRounds: 0, stopAfterChecks: true });
        expect(run.state).toBe('needs-human');

        const problems = diagnose();
        const problem = problems.find((p) => p.kind === 'checks-failed');
        expect(problem).toMatchObject({
            id: 'app:M1.3',
            project: 'app',
            task: 'M1.3',
            kind: 'checks-failed',
            primary: 'agent-fix',
        });
        expect(problem?.headline).toContain('echo "type error in src/a.ts"');
        expect(problem?.excerpt).toContain('type error in src/a.ts');
        expect(problem?.actions).toContain('open');

        const detail = problemDetail({ db, project, runsRoot }, 'app:M1.3');
        expect(detail.sections.some((s) => s.label.startsWith('Failing check:'))).toBe(true);
        expect(detail.sections.find((s) => s.label.startsWith('Failing check:'))?.text).toContain(
            'type error in src/a.ts'
        );
        expect(detail.labels['agent-fix']).toBe('Let the agent fix it');

        const note = agentFixNote(must(problem, 'problem'), latest('M1.3'), project);
        expect(note).toContain('These checks fail on the branch');
        expect(note).toContain('type error in src/a.ts');
    });

    test('verification-failed: verifier findings and verify.md are in the detail', async () => {
        process.env.AKOSO_MOCK_FAIL_FIRST = '1';
        const run = await runTask(ctx, 'M1.3', { maxFixRounds: 0 });
        expect(run.state).toBe('needs-human');

        const problem = diagnose().find((p) => p.kind === 'verification-failed');
        expect(problem?.headline).toBe('Verifier rejected the work');
        expect(problem?.excerpt).toContain('mock failure');

        const detail = problemDetail({ db, project, runsRoot }, 'app:M1.3');
        const labels = detail.sections.map((s) => s.label);
        expect(labels).toContain('Verifier findings');
        expect(labels).toContain('verify.md (full)');
        expect(detail.sections.find((s) => s.label === 'verify.md (full)')?.text).toContain('Verdict: FAIL');
    });

    test('integration-failed: a branch that conflicts with today main is caught by the gate', async () => {
        project.commands.pre_merge = ['true'];
        await runTask(ctx, 'M1.1', { stopAfterChecks: true });
        mkdirSync(join(repo, 'akoso-mock'), { recursive: true });
        writeFileSync(join(repo, 'akoso-mock', 'm1.1.md'), '# main changed this\n');
        sh(repo, 'add', '.');
        sh(repo, 'commit', '-q', '-m', 'main changes the mock file');
        const run = await runTask(ctx, 'M1.1', { resume: true });
        expect(run.state).toBe('needs-human');
        expect(run.step).toBe('integration check failed');

        const problem = diagnose().find((p) => p.kind === 'integration-failed');
        expect(problem?.headline).toContain('Branch breaks when combined with current `main`');
        expect(problem?.actions).toContain('resolve');
        expect(problem?.conflictFiles).toContain('akoso-mock/m1.1.md');
        expect(agentFixNote(must(problem, 'problem'), latest('M1.1'), project)).toContain('git merge main');
    });

    test('merge-conflict: conflictFiles lists the files and the detail shows them', async () => {
        await runTask(ctx, 'M1.2');
        mkdirSync(join(repo, 'akoso-mock'), { recursive: true });
        writeFileSync(join(repo, 'akoso-mock', 'm1.2.md'), '# conflicting main version\n');
        sh(repo, 'add', '.');
        sh(repo, 'commit', '-q', '-m', 'main changes the same file');
        const merged = await mergeTask(ctx, 'M1.2');
        expect(merged.state).toBe('needs-human');

        const problem = diagnose().find((p) => p.kind === 'merge-conflict');
        expect(problem?.conflictFiles).toEqual(['akoso-mock/m1.2.md']);
        expect(problem?.actions).toContain('resolve');
        expect(problem?.actions).toContain('agent-fix');
        const detail = problemDetail({ db, project, runsRoot }, 'app:M1.2');
        expect(detail.sections.find((s) => s.label === 'Files that conflict with main')?.text).toBe(
            'akoso-mock/m1.2.md'
        );
        expect(agentFixNote(must(problem, 'problem'), latest('M1.2'), project)).toContain('git merge main');
    });

    test('merge-hook: a rejected commit hook is explained with its output', async () => {
        await runTask(ctx, 'M1.3');
        const hook = join(repo, '.git', 'hooks', 'pre-commit');
        writeFileSync(hook, '#!/bin/sh\necho "commit message rule failed" >&2\nexit 1\n');
        chmodSync(hook, 0o755);
        const merged = await mergeTask(ctx, 'M1.3');
        expect(merged.state).toBe('needs-human');
        expect(String(merged.data.error)).toContain('commit failed');

        const problem = diagnose().find((p) => p.kind === 'merge-hook');
        expect(problem?.headline).toBe('Merge rejected by a commit hook');
        expect(problem?.excerpt).toContain('commit message rule failed');
        const detail = problemDetail({ db, project, runsRoot }, 'app:M1.3');
        expect(detail.sections.find((s) => s.label === 'Error')?.text).toContain('commit message rule failed');
        expect(agentFixNote(must(problem, 'problem'), latest('M1.3'), project)).toContain('commit hook');
    });

    test('dirty-base: a dirty main checkout is a project-level problem with the diff', async () => {
        writeFileSync(join(repo, 'README.md'), '# dirty main\n');
        const problem = diagnose().find((p) => p.kind === 'dirty-base');
        expect(problem).toMatchObject({
            id: 'app:__base__',
            kind: 'dirty-base',
            primary: 'commit-base',
            hasRun: false,
        });
        expect(problem?.headline).toBe('Main checkout has uncommitted changes');
        expect(problem?.actions).toEqual(['stash', 'commit-base']);

        const detail = problemDetail({ db, project, runsRoot }, 'app:__base__');
        expect(detail.sections.find((s) => s.label === 'Changed files in the main checkout')?.text).toContain(
            'README.md'
        );
        expect(detail.sections.find((s) => s.label === 'Diff summary')?.text).toContain('README.md');
    });

    test('push-failed: a failed push is persisted and becomes a project-level problem', async () => {
        project.limits.auto_merge = false;
        project.push = { enabled: true, remote: 'origin', branch: '', no_verify: true };
        await runTask(ctx, 'M1.1');
        const merged = await mergeTask(ctx, 'M1.1');
        expect(merged.state).toBe('merged');

        const problem = diagnose().find((p) => p.kind === 'push-failed');
        expect(problem).toMatchObject({
            id: 'app:__push__',
            kind: 'push-failed',
            primary: 'push',
        });
        expect(problem?.headline).toContain('Push to origin failed');
        expect(problem?.excerpt).toContain('remote origin is not configured');
        const detail = problemDetail({ db, project, runsRoot }, 'app:__push__');
        expect(detail.sections.find((s) => s.label === 'Push error')?.text).toContain(
            'remote origin is not configured'
        );
    });

    test('stalled: a live-looking run with no progress for over 10 minutes is stalled', async () => {
        const controller = new AbortController();
        const runCtx: PipelineContext = { ...ctx, signal: controller.signal };
        runCtx.registry = newRegistry();
        runCtx.registry.registerRunner(mockRunner);
        runCtx.registry.registerRunner(hangingRunner('hanging'));
        project.agents.builder = { runner: 'hanging', model: '', timeout_min: 1 };
        const running = runTask(runCtx, 'M1.3');
        for (let i = 0; i < 100 && latest('M1.3')?.state !== 'building'; i++) await Bun.sleep(10);
        expect(latest('M1.3').state).toBe('building');

        const future = Date.now() + 11 * 60 * 1000;
        const problem = diagnose({ now: () => future, loopAlive: true }).find((p) => p.kind === 'stalled');
        expect(problem?.state).toBe('stalled');
        expect(problem?.headline).toContain('Run looks stuck (building)');
        expect(problem?.actions).toContain('stop');

        controller.abort();
        const finished = await running;
        expect(finished.state).toBe('stopped');
    });

    test('missing-cli: an agent CLI that cannot start says so plainly', async () => {
        ctx.registry.registerRunner(
            failingRunner('missing', {
                kind: 'missing_cli',
                message: 'claude could not be started (is it installed and on PATH?)',
            })
        );
        project.agents.builder = { runner: 'missing', model: '', timeout_min: 1 };
        const run = await runTask(ctx, 'M1.3');
        expect(run.state).toBe('failed');

        const problem = diagnose().find((p) => p.kind === 'missing-cli');
        expect(problem?.headline).toBe('The agent CLI could not be started');
        expect(problem?.summary).toContain('could not be started');
        expect(problem?.next).toContain('PATH');
        expect(problem?.actions).toContain('resume');
    });

    test('quota: transient quota and billing failures are told apart from task failures', async () => {
        ctx.registry.registerRunner(failingRunner('quota', { kind: 'quota', message: 'usage limit reached' }));
        ctx.registry.registerRunner(
            failingRunner('billing', { kind: 'other', message: 'credit balance is too low for this account' })
        );
        project.agents.builder = { runner: 'quota', model: '', timeout_min: 1 };
        await runTask(ctx, 'M1.3');
        const transient = diagnose().find((p) => p.kind === 'quota');
        expect(transient?.headline).toBe('Model quota or rate limit hit');
        expect(transient?.actions).toEqual(['resume', 'reverify', 'unblock', 'open']);

        project.agents.builder = { runner: 'billing', model: '', timeout_min: 1 };
        await runTask(ctx, 'M1.1');
        const billing = diagnose().find((p) => p.kind === 'quota' && p.headline.includes("account can't be used"));
        expect(billing?.task).toBe('M1.1');
    });

    test('budget: a run over its cost budget stops with a budget problem', async () => {
        const costly = {
            ...mockRunner,
            id: 'costly',
            start: (req: Parameters<typeof mockRunner.start>[0]) => {
                const handle = mockRunner.start(req);
                return {
                    ...handle,
                    result: handle.result.then((result) => ({
                        ...result,
                        usage: { ...result.usage, costUsd: 1 },
                    })),
                };
            },
        } as typeof mockRunner;
        ctx.registry.registerRunner(costly);
        project.agents.builder = { runner: 'costly', model: '', timeout_min: 1 };
        project.limits.run_budget_usd = 0.5;
        const run = await runTask(ctx, 'M1.3');
        expect(run.state).toBe('failed');

        const problem = diagnose().find((p) => p.kind === 'budget');
        expect(problem?.headline).toBe('Run stopped at its cost budget');
        expect(problem?.summary).toContain('budget exceeded');
    });

    test('build-failed: an agent error and a builder that commits nothing are distinct', async () => {
        ctx.registry.registerRunner(failingRunner('crash', { kind: 'other', message: 'compile crashed' }));
        project.agents.builder = { runner: 'crash', model: '', timeout_min: 1 };
        const crashed = await runTask(ctx, 'M1.3');
        expect(crashed.state).toBe('failed');
        const crashProblem = diagnose().find((p) => p.kind === 'build-failed');
        expect(crashProblem?.headline).toBe('The agent run crashed');
        expect(crashProblem?.summary).toContain('compile crashed');

        ctx.registry.registerRunner({
            ...mockRunner,
            id: 'noop',
            start: () => ({
                events: (async function* () {})(),
                result: Promise.resolve({
                    ok: true,
                    exitCode: 0,
                    finalText: 'done',
                    usage: { inputTokens: 0, outputTokens: 0, cacheTokens: 0, costUsd: 0 },
                }),
                stop() {},
            }),
        } as typeof mockRunner);
        project.agents.builder = { runner: 'noop', model: '', timeout_min: 1 };
        const noCommits = await runTask(ctx, 'M1.1');
        expect(noCommits.state).toBe('failed');
        const noCommitProblem = diagnose()
            .filter((p) => p.kind === 'build-failed')
            .find((p) => p.task === 'M1.1');
        expect(noCommitProblem?.headline).toBe('Builder finished without committing anything');
    });

    test('needs-human: an unclassified stop still gives the recorded evidence', async () => {
        project.commands.checks = ['false'];
        const run = await runTask(ctx, 'M1.3', { maxFixRounds: 0, stopAfterChecks: true });
        // Turn this real stopped run into a generic hand-off decision.
        newRunRepository({ DB: db }).update(run.id, {
            step: 'waiting for review',
            data: { verdict: null, issues: null, checks: {} },
        });
        const problem = diagnose().find((p) => p.kind === 'needs-human');
        expect(problem?.headline).toBe('Stopped at: waiting for review');
        expect(problem?.actions).toContain('agent-fix');
    });

    test('stopped: an interrupted run is resumable from its worktree', async () => {
        const controller = new AbortController();
        const runCtx: PipelineContext = { ...ctx, signal: controller.signal };
        runCtx.registry = newRegistry();
        runCtx.registry.registerRunner(mockRunner);
        runCtx.registry.registerRunner(hangingRunner('hanging-stop'));
        project.agents.builder = { runner: 'hanging-stop', model: '', timeout_min: 1 };
        const running = runTask(runCtx, 'M1.3');
        for (let i = 0; i < 100 && latest('M1.3')?.state !== 'building'; i++) await Bun.sleep(10);
        controller.abort();
        const run = await running;
        expect(run.state).toBe('stopped');

        const problem = diagnose().find((p) => p.kind === 'stopped');
        expect(problem?.headline).toBe('Run was stopped');
        expect(problem?.actions).toContain('resume');
        expect(problem?.actions).toContain('run-fresh');
        expect(problem?.actions).toContain('clean');
    });

    test('question: a waiting run is a question problem with the ask text and answer action', async () => {
        const issues = newIssueServiceFromDb({ DB: db });
        issues.create({ project: 'app', key: 'M1.9', title: 'Waiting task', status: 'in_review' });
        const questionAt = new Date().toISOString();
        newRunRepository({ DB: db }).create({
            project: 'app',
            task: 'M1.9',
            state: 'waiting',
            step: 'question',
            artifactDir: join(root, 'question-run'),
            data: { question: 'Which database should this use?', question_at: questionAt, session_id: 'sess-1' },
        });
        // Another task finished later with a higher run id: the waiting question must still be diagnosed.
        newRunRepository({ DB: db }).create({
            project: 'app',
            task: 'M1.3',
            state: 'merged',
            step: 'merged',
            artifactDir: join(root, 'newer-run'),
        });
        const problems = diagnose();
        expect(problems.map((p) => p.task)).toContain('M1.9');
        const problem = problems.find((p) => p.kind === 'question');
        expect(problem).toMatchObject({
            id: 'app:M1.9',
            task: 'M1.9',
            kind: 'question',
            state: 'waiting',
            primary: 'answer',
            question: 'Which database should this use?',
            excerpt: 'Which database should this use?',
        });
        expect(problem?.actions).toEqual(['answer', 'open']);
        const detail = problemDetail({ db, project, runsRoot }, 'app:M1.9');
        expect(detail.sections.find((s) => s.label === 'Question')?.text).toBe('Which database should this use?');
        expect(detail.labels.answer).toBe('Answer and send back');
    });

    test('blocked: a blocked issue with no run is a problem with the reason', async () => {
        const issues = newIssueServiceFromDb({ DB: db });
        issues.create({ project: 'app', key: 'M1.9', title: 'Blocked task', status: 'blocked' });
        issues.update('app', 'M1.9', {
            blockedReason: 'Waiting for the API key',
            blockedAt: '2026-01-01T00:00:00+00:00',
        });
        const problem = diagnose().find((p) => p.id === 'app:M1.9');
        expect(problem).toMatchObject({
            kind: 'blocked',
            headline: 'Skipped by the supervisor',
            primary: 'unblock',
            hasRun: false,
        });
        expect(problem?.summary).toContain('Waiting for the API key');
        const detail = problemDetail({ db, project, runsRoot }, 'app:M1.9');
        expect(detail.sections.find((s) => s.label === 'Why the supervisor blocked it')?.text).toBe(
            'Waiting for the API key'
        );
    });

    test('blocked: the scheduler records why it gave up and the run problem offers unblock', async () => {
        project.limits.requeue_attempts = 0;
        project.limits.builders = 1;
        project.limits.verifiers = 1;
        project.limits.autopilot = true;
        ctx.registry.registerRunner(failingRunner('always-fails', { kind: 'other', message: 'compile crashed' }));
        for (const role of ['builder', 'verifier', 'researcher']) {
            project.agents[role] = { runner: 'always-fails', model: '', timeout_min: 1 };
        }
        const scheduler = track(newScheduler(() => ctx, { once: true, intervalMs: 5 }));
        await scheduler.run();
        const run = latest('M1.3');
        expect(run.data.gave_up).toBe(true);
        expect(String(run.data.gave_up_reason)).toContain('automatic retries exhausted');
        const issue = newIssueServiceFromDb({ DB: db }).require('app', 'M1.3');
        expect(issue.status).toBe('blocked');
        expect(issue.blockedReason).toContain('automatic retries exhausted');

        const problem = diagnose().find((p) => p.id === 'app:M1.3');
        expect(problem?.blocked?.reason).toContain('automatic retries exhausted');
        expect(problem?.actions).toContain('unblock');
        expect(problem?.summary).toContain('The supervisor stopped retrying it');
    });
});

describe('problem list and detail', () => {
    test('diagnoseAll, getProblem, missing id, and run facts', async () => {
        project.commands.checks = ['false'];
        await runTask(ctx, 'M1.1', { maxFixRounds: 0, stopAfterChecks: true });
        const all = diagnoseAll({ db, projects: [project], runsRoot });
        expect(all.map((p) => p.id)).toContain('app:M1.1');
        expect(getProblem({ db, project, runsRoot }, 'app:M1.1')?.task).toBe('M1.1');
        expect(getProblem({ db, project, runsRoot }, 'app:nope')).toBeUndefined();
        expect(() => problemDetail({ db, project, runsRoot }, 'app:nope')).toThrow('no problem app:nope');
        expect(agentFixNote({ kind: 'build-failed' }, latest('M1.1'))).toBe('');
    });
});
