import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunnerAdapter, RunnerEvent, RunnerHandle, RunRequest, RunResult } from '@akoso/adapter-sdk';
import { formatAgentFile, initProject, loadProject, type ResolvedProject } from '@akoso/config';
import { type Database, openDb } from '@akoso/db';
import mockRunner from '@akoso/runner-mock';
import { runSync } from '@akoso/shared';
import markdownSource from '@akoso/source-markdown';
import {
    newAgentSessionRepository,
    newAgentSessionService,
    newEventBus,
    newIssueServiceFromDb,
    newRegistry,
    newRunRepository,
    newScheduler,
    type PipelineContext,
    type Run,
    runTask,
    type Scheduler,
    syncSource,
} from '../src';

const PLAN = `# Plan

- [ ] **M1.1 Login form** — email and password
  - Accept: a user can sign in
`;

const usage = () => ({ inputTokens: 0, outputTokens: 0, cacheTokens: 0, costUsd: 0 });

function failingHandle(sessionId?: string, message = 'session not found'): RunnerHandle {
    const result: RunResult = {
        ok: false,
        exitCode: 1,
        finalText: '',
        sessionId,
        usage: usage(),
        error: { kind: 'other', message },
    };
    return {
        events: {
            async *[Symbol.asyncIterator](): AsyncIterator<RunnerEvent> {
                /* no events */
            },
        },
        result: Promise.resolve(result),
        stop() {},
    };
}

let root: string;
let saved: NodeJS.ProcessEnv;
let db: Database;
let repo: string;
let project: ResolvedProject;
let ctx: PipelineContext;
let runsRoot: string;
let now: number;
let schedulers: Scheduler[] = [];

function sh(cwd: string, ...args: string[]) {
    const result = runSync(['git', '-C', cwd, ...args]);
    if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
}

function writeScout(
    input: { heartbeat_min?: number; wake_triggers?: ('assigned' | 'commented' | 'approved')[]; runner?: string } = {}
): void {
    mkdirSync(join(repo, '.akoso', 'agents'), { recursive: true });
    writeFileSync(
        join(repo, '.akoso', 'agents', 'scout.md'),
        formatAgentFile({
            role: 'builder',
            runner: input.runner ?? 'mock',
            model: '',
            skills: [],
            manager: null,
            timeout_min: 5,
            heartbeat_min: input.heartbeat_min ?? 0,
            wake_triggers: input.wake_triggers ?? [],
            instructions: 'Watch the board.',
        })
    );
}

function scheduler(extra: Partial<Parameters<typeof newScheduler>[1]> = {}): Scheduler {
    const made = newScheduler(() => ctx, {
        now: () => now,
        intervalMs: 5,
        heartbeatsPerTick: 10,
        ...extra,
    });
    schedulers.push(made);
    return made;
}

const hbRuns = () => newRunRepository({ DB: db }).list({ project: 'app', kind: 'heartbeat' });
const terminal = (run: Run) => ['done', 'failed', 'stopped'].includes(run.state);

async function waitUntil(check: () => boolean, timeoutMs = 4000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
        if (Date.now() > deadline) throw new Error('timed out waiting for condition');
        await Bun.sleep(10);
    }
}

async function tickAndWaitHeartbeat(s: Scheduler, count: number): Promise<Run> {
    await s.tick();
    await waitUntil(() => {
        const list = hbRuns();
        return list.length >= count && list.every(terminal);
    });
    return hbRuns()[0] as Run;
}

function registerRecording(id: string, requests: RunRequest[]): void {
    const adapter: RunnerAdapter = {
        ...mockRunner,
        id,
        capabilities: { ...mockRunner.capabilities, resume: true },
        start(req: RunRequest) {
            requests.push(req);
            return mockRunner.start(req);
        },
    };
    ctx.registry.registerRunner(adapter);
}

beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'akoso-sessions-'));
    saved = { ...process.env };
    process.env.XDG_CONFIG_HOME = join(root, 'config');
    process.env.XDG_DATA_HOME = join(root, 'data');
    process.env.LOCALAPPDATA = join(root, 'local');
    delete process.env.AKOSO_MOCK_DELAY;
    delete process.env.AKOSO_MOCK_ASK;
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
    project.limits.builders = 0;
    project.limits.verifiers = 0;
    project.limits.auto_merge = false;
    project.limits.autopilot = false;
    project.limits.requeue_attempts = 0;

    const registry = newRegistry();
    registry.registerRunner(mockRunner);
    registry.registerSource(markdownSource);
    runsRoot = join(root, 'runs');
    ctx = { db, registry, project, bus: newEventBus(), runsRoot };
    await syncSource(db, newIssueServiceFromDb({ DB: db }), 'app', markdownSource, {
        repo,
        options: { ...project.tasks },
    });
    now = Date.parse('2030-01-01T00:00:00Z');
});

afterEach(async () => {
    await Promise.all(schedulers.map((s) => s.shutdown()));
    schedulers = [];
    db.close(true);
    process.env = saved;
    rmSync(root, { recursive: true, force: true });
});

describe('agent session repository and service', () => {
    test('upserts, reads, checks freshness/expiry and clears rows', () => {
        let clock = Date.parse('2030-01-01T00:00:00Z');
        const sessionsRepo = newAgentSessionRepository({ DB: db });
        const sessions = newAgentSessionService({ agentSessions: sessionsRepo, now: () => clock });

        const first = sessions.save({
            project: 'app',
            agent: 'builder',
            issueKey: 'M1.1',
            runner: 'mock',
            model: '',
            sessionId: 's-1',
        });
        expect(first).toMatchObject({
            project: 'app',
            agent: 'builder',
            issueKey: 'M1.1',
            runner: 'mock',
            model: '',
            sessionId: 's-1',
            status: 'usable',
        });
        expect(first.lastUsedAt).toBe(first.updatedAt);
        expect(sessions.get('app', 'builder', 'M1.1')?.sessionId).toBe('s-1');
        expect(sessions.isFresh(first, { maxAgeMin: 1, nowMs: clock })).toBe(true);
        expect(sessions.isFresh(first, { maxAgeMin: 1, nowMs: clock + 60_000 })).toBe(true);
        expect(sessions.isFresh(first, { maxAgeMin: 1, nowMs: clock + 61_000 })).toBe(false);
        expect(sessions.isFresh(first, { maxAgeMin: 1, runner: 'other', nowMs: clock })).toBe(false);
        expect(sessions.isFresh(first, { maxAgeMin: 1, runner: 'mock', model: 'other', nowMs: clock })).toBe(false);
        expect(sessions.isFresh(first, { maxAgeMin: 0, nowMs: clock })).toBe(false);

        clock += 1000;
        const replaced = sessions.save({
            project: 'app',
            agent: 'builder',
            issueKey: 'M1.1',
            runner: 'mock',
            model: '',
            sessionId: 's-2',
        });
        expect(replaced.id).toBe(first.id);
        expect(replaced.createdAt).toBe(first.createdAt);
        expect(replaced.sessionId).toBe('s-2');
        expect(replaced.status).toBe('usable');

        // Rows without an issue key represent agent-wide heartbeat sessions.
        const heartbeat = sessions.save({
            project: 'app',
            agent: 'scout',
            runner: 'mock',
            model: '',
            sessionId: 'h-1',
        });
        expect(heartbeat.issueKey).toBe('');
        expect(sessions.get('app', 'scout', '')?.sessionId).toBe('h-1');
        expect(sessions.get('app', 'scout', null)?.sessionId).toBe('h-1');

        // Expired rows are cleared by resolve.
        const old = sessions.save({
            project: 'app',
            agent: 'builder',
            issueKey: 'M1.2',
            runner: 'mock',
            model: '',
            sessionId: 'old',
        });
        expect(old.sessionId).toBe('old');
        clock += 3 * 60_000;
        expect(
            sessions.resolve({
                project: 'app',
                agent: 'builder',
                issueKey: 'M1.2',
                maxAgeMin: 1,
                runner: 'mock',
                model: '',
                nowMs: clock,
            })
        ).toBeUndefined();
        expect(sessions.get('app', 'builder', 'M1.2')).toBeUndefined();

        const failed = sessions.markFailed('app', 'builder', 'M1.1');
        expect(failed?.status).toBe('failed');
        expect(sessions.isFresh(failed, { maxAgeMin: 60, nowMs: clock })).toBe(false);

        expect(sessions.clearForAgent('app', 'builder')).toBe(1);
        expect(sessions.get('app', 'builder', 'M1.1')).toBeUndefined();
        expect(sessions.clear('app', 'scout')).toBe(true);
        expect(sessions.clearForProject('app')).toBe(0);
    });
});

describe('heartbeat session resume', () => {
    test('stores the first session and resumes it on the next wake when fresh', async () => {
        writeScout({ heartbeat_min: 5, runner: 'recording' });
        const requests: RunRequest[] = [];
        registerRecording('recording', requests);
        const s = scheduler();

        const firstRun = await tickAndWaitHeartbeat(s, 1);
        expect(firstRun.state).toBe('done');
        expect(requests).toHaveLength(1);
        expect(requests[0]?.resumeSession).toBeUndefined();

        const sessions = newAgentSessionService({ agentSessions: newAgentSessionRepository({ DB: db }) });
        const stored = sessions.get('app', 'scout', '');
        expect(stored?.runner).toBe('recording');
        expect(stored?.sessionId).toMatch(/^mock-/);
        expect(stored?.sessionId).toBe(String(firstRun.data.session_id));

        now += 5 * 60_000;
        const secondRun = await tickAndWaitHeartbeat(s, 2);
        expect(secondRun.state).toBe('done');
        expect(requests).toHaveLength(2);
        expect(requests[1]?.resumeSession).toBe(stored?.sessionId);
        const after = sessions.get('app', 'scout', '');
        expect(after?.sessionId).toBe(stored?.sessionId);
        expect(String(after?.updatedAt) >= String(stored?.updatedAt)).toBe(true);
    });

    test('a runner without resume capability always starts fresh', async () => {
        writeScout({ heartbeat_min: 5, runner: 'noresume' });
        const requests: RunRequest[] = [];
        ctx.registry.registerRunner({
            ...mockRunner,
            id: 'noresume',
            capabilities: { ...mockRunner.capabilities, resume: false },
            start(req: RunRequest) {
                requests.push(req);
                return mockRunner.start(req);
            },
        } as RunnerAdapter);
        const s = scheduler();
        await tickAndWaitHeartbeat(s, 1);
        const sessions = newAgentSessionService({ agentSessions: newAgentSessionRepository({ DB: db }) });
        const first = sessions.get('app', 'scout', '')?.sessionId;

        now += 5 * 60_000;
        await tickAndWaitHeartbeat(s, 2);
        expect(requests).toHaveLength(2);
        expect(requests[1]?.resumeSession).toBeUndefined();
        const second = sessions.get('app', 'scout', '')?.sessionId;
        expect(second).toBeDefined();
        expect(second).not.toBe(first);
    });

    test('an expired session starts fresh and replaces the stored row', async () => {
        writeScout({ heartbeat_min: 5, runner: 'recording' });
        const requests: RunRequest[] = [];
        registerRecording('recording', requests);
        const s = scheduler();
        await tickAndWaitHeartbeat(s, 1);
        const sessions = newAgentSessionService({ agentSessions: newAgentSessionRepository({ DB: db }) });
        const first = sessions.get('app', 'scout', '')?.sessionId;

        project.limits.session_max_age_min = 0;
        now += 5 * 60_000;
        await tickAndWaitHeartbeat(s, 2);
        expect(requests).toHaveLength(2);
        expect(requests[1]?.resumeSession).toBeUndefined();
        const second = sessions.get('app', 'scout', '')?.sessionId;
        expect(second).toBeDefined();
        expect(second).not.toBe(first);
    });

    test('a failed resumed wake retries fresh once and saves the new session', async () => {
        writeScout({ heartbeat_min: 5, runner: 'flaky' });
        const requests: RunRequest[] = [];
        ctx.registry.registerRunner({
            ...mockRunner,
            id: 'flaky',
            capabilities: { ...mockRunner.capabilities, resume: true },
            start(req: RunRequest) {
                requests.push(req);
                if (req.resumeSession) return failingHandle(req.resumeSession, 'session expired');
                return mockRunner.start(req);
            },
        } as RunnerAdapter);
        const s = scheduler();
        await tickAndWaitHeartbeat(s, 1);
        const sessions = newAgentSessionService({ agentSessions: newAgentSessionRepository({ DB: db }) });
        const first = sessions.get('app', 'scout', '')?.sessionId;
        expect(first).toBeDefined();

        now += 5 * 60_000;
        const secondRun = await tickAndWaitHeartbeat(s, 2);
        expect(secondRun.state).toBe('done');
        expect(requests.map((r) => r.resumeSession)).toEqual([undefined, first, undefined]);
        const after = sessions.get('app', 'scout', '');
        expect(after?.status).toBe('usable');
        expect(after?.sessionId).toBeDefined();
        expect(after?.sessionId).not.toBe(first);
    });

    test('a resumed failure retries fresh once, then the next wake starts fresh again', async () => {
        writeScout({ heartbeat_min: 5, runner: 'alwaysfails' });
        const requests: RunRequest[] = [];
        let calls = 0;
        ctx.registry.registerRunner({
            ...mockRunner,
            id: 'alwaysfails',
            capabilities: { ...mockRunner.capabilities, resume: true },
            start(req: RunRequest) {
                requests.push(req);
                calls++;
                if (calls === 1) return mockRunner.start(req);
                return failingHandle(req.resumeSession, 'broken');
            },
        } as RunnerAdapter);
        const s = scheduler();
        await tickAndWaitHeartbeat(s, 1);
        const sessions = newAgentSessionService({ agentSessions: newAgentSessionRepository({ DB: db }) });
        const first = sessions.get('app', 'scout', '')?.sessionId;
        expect(first).toBeDefined();

        now += 5 * 60_000;
        const secondRun = await tickAndWaitHeartbeat(s, 2);
        expect(secondRun.state).toBe('failed');
        // Resumed attempt failed, then exactly one fresh retry.
        expect(requests.map((r) => r.resumeSession)).toEqual([undefined, first, undefined]);
        expect(sessions.get('app', 'scout', '')?.status).toBe('failed');

        now += 5 * 60_000;
        const thirdRun = await tickAndWaitHeartbeat(s, 3);
        expect(thirdRun.state).toBe('failed');
        // A failed stored row is not resumed: one fresh attempt only.
        expect(requests).toHaveLength(4);
        expect(requests[3]?.resumeSession).toBeUndefined();
    });
});

describe('T18 reply session resume', () => {
    test('a fresh stored session is resumed in the same run and worktree', async () => {
        process.env.AKOSO_MOCK_ASK = '1';
        const requests: RunRequest[] = [];
        registerRecording('recording', requests);
        project.agents.builder = { runner: 'recording', model: '', timeout_min: 1 };

        const first = await runTask(ctx, 'M1.1');
        expect(first.state).toBe('waiting');
        const sessions = newAgentSessionService({ agentSessions: newAgentSessionRepository({ DB: db }) });
        const stored = sessions.get('app', 'builder', 'M1.1');
        expect(stored?.sessionId).toMatch(/^mock-/);
        expect(stored?.status).toBe('usable');

        delete process.env.AKOSO_MOCK_ASK;
        const replied = await runTask(ctx, 'M1.1', { resume: true, answer: 'Use option B' });
        expect(replied.id).toBe(first.id);
        expect(replied.worktree).toBe(first.worktree);
        expect(replied.state).toBe('passed');
        expect(requests).toHaveLength(2);
        expect(requests[1]?.resumeSession).toBe(stored?.sessionId);
        expect(replied.data.session_id).toBe(stored?.sessionId);
        expect(sessions.get('app', 'builder', 'M1.1')?.sessionId).toBe(stored?.sessionId);
    });

    test('an expired stored session starts fresh on reply in the same run', async () => {
        process.env.AKOSO_MOCK_ASK = '1';
        const requests: RunRequest[] = [];
        registerRecording('recording', requests);
        project.agents.builder = { runner: 'recording', model: '', timeout_min: 1 };

        const first = await runTask(ctx, 'M1.1');
        const sessions = newAgentSessionService({ agentSessions: newAgentSessionRepository({ DB: db }) });
        const stored = sessions.get('app', 'builder', 'M1.1');
        expect(stored?.sessionId).toBeDefined();

        project.limits.session_max_age_min = 0;
        delete process.env.AKOSO_MOCK_ASK;
        const replied = await runTask(ctx, 'M1.1', { resume: true, answer: 'Use option B' });
        expect(replied.id).toBe(first.id);
        expect(replied.worktree).toBe(first.worktree);
        expect(replied.state).toBe('passed');
        expect(requests).toHaveLength(2);
        expect(requests[1]?.resumeSession).toBeUndefined();
        const afterRow = sessions.get('app', 'builder', 'M1.1');
        expect(afterRow?.sessionId).toBeDefined();
        expect(afterRow?.sessionId).not.toBe(stored?.sessionId);
        expect(replied.data.session_id).toBe(afterRow?.sessionId);
    });

    test('a runner without resume capability starts fresh on reply', async () => {
        process.env.AKOSO_MOCK_ASK = '1';
        const requests: RunRequest[] = [];
        registerRecording('recording', requests);
        project.agents.builder = { runner: 'recording', model: '', timeout_min: 1 };
        const first = await runTask(ctx, 'M1.1');
        const sessions = newAgentSessionService({ agentSessions: newAgentSessionRepository({ DB: db }) });
        const stored = sessions.get('app', 'builder', 'M1.1');

        const noresumeRequests: RunRequest[] = [];
        ctx.registry.registerRunner({
            ...mockRunner,
            id: 'noresume',
            capabilities: { ...mockRunner.capabilities, resume: false },
            start(req: RunRequest) {
                noresumeRequests.push(req);
                return mockRunner.start(req);
            },
        } as RunnerAdapter);
        project.agents.builder = { runner: 'noresume', model: '', timeout_min: 1 };
        delete process.env.AKOSO_MOCK_ASK;
        const replied = await runTask(ctx, 'M1.1', { resume: true, answer: 'Use option B' });
        expect(replied.id).toBe(first.id);
        expect(replied.state).toBe('passed');
        expect(noresumeRequests).toHaveLength(1);
        expect(noresumeRequests[0]?.resumeSession).toBeUndefined();
        expect(sessions.get('app', 'builder', 'M1.1')?.sessionId).not.toBe(stored?.sessionId);
    });

    test('a failed resumed reply retries fresh once and saves the new session', async () => {
        process.env.AKOSO_MOCK_ASK = '1';
        const requests: RunRequest[] = [];
        ctx.registry.registerRunner({
            ...mockRunner,
            id: 'flakyReply',
            capabilities: { ...mockRunner.capabilities, resume: true },
            start(req: RunRequest) {
                requests.push(req);
                if (req.resumeSession) return failingHandle(req.resumeSession, 'session gone');
                return mockRunner.start(req);
            },
        } as RunnerAdapter);
        project.agents.builder = { runner: 'flakyReply', model: '', timeout_min: 1 };

        const first = await runTask(ctx, 'M1.1');
        expect(first.state).toBe('waiting');
        const sessions = newAgentSessionService({ agentSessions: newAgentSessionRepository({ DB: db }) });
        const stored = sessions.get('app', 'builder', 'M1.1');
        expect(stored?.sessionId).toBeDefined();

        delete process.env.AKOSO_MOCK_ASK;
        const replied = await runTask(ctx, 'M1.1', { resume: true, answer: 'Use option B' });
        expect(replied.id).toBe(first.id);
        expect(replied.worktree).toBe(first.worktree);
        expect(replied.state).toBe('passed');
        expect(requests.map((r) => r.resumeSession)).toEqual([undefined, stored?.sessionId, undefined]);
        const afterRow = sessions.get('app', 'builder', 'M1.1');
        expect(afterRow?.status).toBe('usable');
        expect(afterRow?.sessionId).toBeDefined();
        expect(afterRow?.sessionId).not.toBe(stored?.sessionId);
    });
});

describe('fix round session resume', () => {
    test('a fix round resumes the builder session from the previous round', async () => {
        const requests: RunRequest[] = [];
        registerRecording('recording', requests);
        project.agents.builder = { runner: 'recording', model: '', timeout_min: 1 };
        project.agents.verifier = { runner: 'mock', model: '', timeout_min: 1 };
        process.env.AKOSO_MOCK_FAIL_FIRST = '1';

        const run = await runTask(ctx, 'M1.1');
        expect(run).toMatchObject({ state: 'passed', data: { round: 2, verdict: 'PASS' } });
        expect(requests).toHaveLength(2);
        expect(requests[0]?.resumeSession).toBeUndefined();
        const sessionId = String(run.data.builder_session ?? '');
        expect(sessionId).toMatch(/^mock-/);
        expect(requests[1]?.resumeSession).toBe(sessionId);
        const sessions = newAgentSessionService({ agentSessions: newAgentSessionRepository({ DB: db }) });
        expect(sessions.get('app', 'builder', 'M1.1')?.sessionId).toBe(sessionId);
    });

    test('an expired builder session starts fresh in the fix round', async () => {
        const requests: RunRequest[] = [];
        registerRecording('recording', requests);
        project.agents.builder = { runner: 'recording', model: '', timeout_min: 1 };
        project.agents.verifier = { runner: 'mock', model: '', timeout_min: 1 };
        project.limits.session_max_age_min = 0;
        process.env.AKOSO_MOCK_FAIL_FIRST = '1';

        const run = await runTask(ctx, 'M1.1');
        expect(run).toMatchObject({ state: 'passed', data: { round: 2, verdict: 'PASS' } });
        expect(requests).toHaveLength(2);
        expect(requests[1]?.resumeSession).toBeUndefined();
        const sessions = newAgentSessionService({ agentSessions: newAgentSessionRepository({ DB: db }) });
        expect(sessions.get('app', 'builder', 'M1.1')?.sessionId).toBe(String(run.data.builder_session ?? ''));
    });

    test('a failed resumed fix round retries fresh once in the same run and worktree', async () => {
        const requests: RunRequest[] = [];
        ctx.registry.registerRunner({
            ...mockRunner,
            id: 'flakyFix',
            capabilities: { ...mockRunner.capabilities, resume: true },
            start(req: RunRequest) {
                requests.push(req);
                if (req.resumeSession) return failingHandle(req.resumeSession, 'session gone');
                return mockRunner.start(req);
            },
        } as RunnerAdapter);
        project.agents.builder = { runner: 'flakyFix', model: '', timeout_min: 1 };
        project.agents.verifier = { runner: 'mock', model: '', timeout_min: 1 };
        process.env.AKOSO_MOCK_FAIL_FIRST = '1';

        const run = await runTask(ctx, 'M1.1');
        expect(run).toMatchObject({ state: 'passed', data: { round: 2, verdict: 'PASS' } });
        expect(requests).toHaveLength(3);
        expect(requests[0]?.resumeSession).toBeUndefined();
        const attempted = requests[1]?.resumeSession;
        expect(typeof attempted).toBe('string');
        expect(requests[2]?.resumeSession).toBeUndefined();
        const sessions = newAgentSessionService({ agentSessions: newAgentSessionRepository({ DB: db }) });
        const afterRow = sessions.get('app', 'builder', 'M1.1');
        expect(afterRow?.status).toBe('usable');
        expect(afterRow?.sessionId).toBeDefined();
        expect(afterRow?.sessionId).not.toBe(attempted);
        expect(afterRow?.sessionId).toBe(String(run.data.builder_session ?? ''));
    });

    test('a named assignee stores and resumes the session under the agent name', async () => {
        const requests: RunRequest[] = [];
        registerRecording('aliceRunner', requests);
        writeFileSync(
            join(repo, '.akoso', 'agents', 'alice.md'),
            formatAgentFile({
                role: 'builder',
                runner: 'aliceRunner',
                model: '',
                skills: [],
                manager: null,
                timeout_min: 1,
                instructions: 'Alice builds features.',
            })
        );
        newIssueServiceFromDb({ DB: db }).update('app', 'M1.1', { assignee: 'alice' });
        process.env.AKOSO_MOCK_FAIL_FIRST = '1';

        const run = await runTask(ctx, 'M1.1');
        expect(run.state).toBe('passed');
        expect(requests).toHaveLength(2);
        const sessionId = String(run.data.builder_session ?? '');
        expect(requests[1]?.resumeSession).toBe(sessionId);
        const sessions = newAgentSessionService({ agentSessions: newAgentSessionRepository({ DB: db }) });
        expect(sessions.get('app', 'alice', 'M1.1')?.sessionId).toBe(sessionId);
        expect(sessions.get('app', 'builder', 'M1.1')).toBeUndefined();
    });
});
