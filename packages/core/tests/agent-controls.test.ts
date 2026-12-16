import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatAgentFile, initProject, loadProject, type ResolvedProject } from '@akoso/config';
import { type Database, openDb } from '@akoso/db';
import mockRunner from '@akoso/runner-mock';
import { killTree, pidAlive, runSync } from '@akoso/shared';
import {
    newAgentRepository,
    newAgentService,
    newEventBus,
    newIssueRepository,
    newIssueServiceFromDb,
    newRegistry,
    newRunRepository,
    newScheduler,
    type PipelineContext,
    type Scheduler,
} from '../src';

let root: string;
let saved: NodeJS.ProcessEnv;
let db: Database;
let repo: string;
let project: ResolvedProject;
let ctx: PipelineContext;
let events: { type: string; [key: string]: unknown }[];
let schedulers: Scheduler[];

function sh(cwd: string, ...args: string[]) {
    const result = runSync(['git', '-C', cwd, ...args]);
    if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
}

function writeAgent(name: string, role: string, instructions = 'Do the work.'): void {
    mkdirSync(join(repo, '.akoso', 'agents'), { recursive: true });
    writeFileSync(
        join(repo, '.akoso', 'agents', `${name}.md`),
        formatAgentFile({
            role,
            runner: 'mock',
            model: '',
            skills: [],
            manager: null,
            timeout_min: 2,
            instructions,
        })
    );
}

function makeIssue(key: string, assignee: string, status: 'todo' | 'in_progress' | 'backlog' | 'done' = 'todo') {
    return newIssueServiceFromDb({ DB: db }).create({
        project: 'app',
        key,
        title: `Task ${key}`,
        body: 'Do it.',
        assignee,
        status,
    });
}

function service() {
    return newAgentService({ agents: newAgentRepository({ DB: db }), db, bus: ctx.bus });
}

const scope = () => ({ name: 'app', path: repo });
const latestRun = (task: string) => newRunRepository({ DB: db }).list({ project: 'app', task, limit: 1 })[0];

async function waitUntil(check: () => boolean, timeoutMs = 3000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
        if (Date.now() > deadline) throw new Error('timed out waiting for condition');
        await Bun.sleep(20);
    }
}

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-controls-'));
    saved = { ...process.env };
    process.env.XDG_CONFIG_HOME = join(root, 'config');
    process.env.XDG_DATA_HOME = join(root, 'data');
    process.env.LOCALAPPDATA = join(root, 'local');
    delete process.env.AKOSO_MOCK_DELAY;
    delete process.env.AKOSO_MOCK_ASK;
    delete process.env.AKOSO_MOCK_FAIL_FIRST;
    delete process.env.AKOSO_MOCK_FAIL_STAGE;
    db = openDb(join(root, 'a.db'));

    repo = join(root, 'app');
    mkdirSync(join(repo, 'docs'), { recursive: true });
    sh(root, 'init', '-q', '-b', 'main', repo);
    sh(repo, 'config', 'user.email', 't@example.com');
    sh(repo, 'config', 'user.name', 't');
    writeFileSync(join(repo, 'README.md'), '# app\n');
    writeFileSync(join(repo, 'docs', 'PLAN.md'), '- [ ] **M1.1 First** — go\n');
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-q', '-m', 'init');
    initProject(db, repo, 'app');
    writeAgent('scout', 'builder', 'Scout builds carefully.');
    writeAgent('reviewer', 'verifier', 'Reviewer reviews carefully.');
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-q', '-m', 'agents');

    project = loadProject(repo);
    project.tasks.source = 'native';
    project.tasks.file = '';
    project.commands.checks = ['test -f README.md'];
    project.commands.setup = [];
    project.research.auto = false;
    project.limits.builders = 1;
    project.limits.verifiers = 0;
    project.limits.auto_merge = false;
    for (const role of ['builder', 'verifier', 'researcher']) {
        project.agents[role] = { runner: 'mock', model: '', timeout_min: 1 };
    }
    events = [];
    const bus = newEventBus();
    for (const type of ['agent.paused', 'agent.resumed', 'agent.reassigned', 'agent.terminated'] as const) {
        bus.on(type, (event) => {
            events.push(event as unknown as { type: string; [key: string]: unknown });
        });
    }
    ctx = { db, registry: newRegistry(), project, bus, runsRoot: join(root, 'runs') };
    ctx.registry.registerRunner(mockRunner);
    schedulers = [];
});

afterEach(async () => {
    await Promise.all(schedulers.map((scheduler) => scheduler.shutdown()));
    db.close(true);
    process.env = saved;
    rmSync(root, { recursive: true, force: true });
});

describe('agent pause and resume', () => {
    test('pauses, resumes, records activity and events, and rejects unknown agents', () => {
        const agents = service();
        const paused = agents.pauseAgent(scope(), 'scout', 'ada');
        expect(paused).toMatchObject({ name: 'scout', paused: true });
        expect(agents.get(scope(), 'scout')?.paused).toBe(true);
        expect(events.map((event) => event.type)).toEqual(['agent.paused']);
        expect(events[0]).toMatchObject({ type: 'agent.paused', project: 'app', name: 'scout', actor: 'ada' });
        const activity = db
            .query("SELECT actor, kind, message, data FROM activity WHERE project = 'app' AND kind = 'agent.paused'")
            .all() as { actor: string; kind: string; message: string; data: string }[];
        expect(activity).toHaveLength(1);
        expect(activity[0]).toMatchObject({ actor: 'ada', kind: 'agent.paused', message: 'scout paused' });
        expect(JSON.parse(activity[0]?.data ?? '{}')).toEqual({ agent: 'scout' });

        const resumed = agents.resumeAgent(scope(), 'scout', 'ada');
        expect(resumed.paused).toBe(false);
        expect(events.map((event) => event.type)).toEqual(['agent.paused', 'agent.resumed']);
        expect(() => agents.pauseAgent(scope(), 'ghost')).toThrow(/no agent ghost in app/);
    });

    test('scheduler skips work assigned to a paused agent and starts it after resume', async () => {
        const agents = service();
        makeIssue('T-1', 'scout');
        agents.pauseAgent(scope(), 'scout', 'ada');

        const pausedScheduler = newScheduler(() => ctx, { once: true, intervalMs: 5 });
        schedulers.push(pausedScheduler);
        await pausedScheduler.run();
        expect(latestRun('T-1')).toBeUndefined();
        expect(newIssueServiceFromDb({ DB: db }).require('app', 'T-1').status).toBe('todo');

        agents.resumeAgent(scope(), 'scout', 'ada');
        const resumedScheduler = newScheduler(() => ctx, { once: true, intervalMs: 5 });
        schedulers.push(resumedScheduler);
        await resumedScheduler.run();
        expect(latestRun('T-1')?.state).toBe('built');
    });
});

describe('agent reassign', () => {
    test('moves only open issues from one agent to another with attribution and activity', () => {
        const agents = service();
        makeIssue('T-1', 'scout', 'todo');
        makeIssue('T-2', 'scout', 'in_progress');
        makeIssue('T-3', 'scout', 'done');
        makeIssue('T-4', 'reviewer', 'todo');
        makeIssue('T-5', 'scout', 'backlog');

        const result = agents.reassignAgent(scope(), 'scout', 'reviewer', 'ada');

        expect(result).toMatchObject({ from: 'scout', to: 'reviewer', count: 3, keys: ['T-1', 'T-2', 'T-5'] });
        expect(result.issues).toHaveLength(3);
        const issues = newIssueRepository({ DB: db });
        for (const key of ['T-1', 'T-2', 'T-5']) {
            expect(issues.require('app', key)).toMatchObject({ assignee: 'reviewer', updatedBy: 'ada' });
        }
        expect(issues.require('app', 'T-3')).toMatchObject({ assignee: 'scout', status: 'done' });
        expect(issues.require('app', 'T-4')).toMatchObject({ assignee: 'reviewer' });
        expect(events).toContainEqual({
            type: 'agent.reassigned',
            project: 'app',
            from: 'scout',
            to: 'reviewer',
            count: 3,
            issueKeys: ['T-1', 'T-2', 'T-5'],
        });
        const row = db
            .query("SELECT actor, kind, message, data FROM activity WHERE kind = 'agent.reassigned'")
            .get() as { actor: string; kind: string; message: string; data: string };
        expect(row).toMatchObject({
            actor: 'ada',
            kind: 'agent.reassigned',
            message: 'reassigned 3 open issues from scout to reviewer',
        });
        expect(JSON.parse(row.data)).toEqual({
            from: 'scout',
            to: 'reviewer',
            count: 3,
            issueKeys: ['T-1', 'T-2', 'T-5'],
        });
    });

    test('rejects self-reassign and unknown agents', () => {
        const agents = service();
        expect(() => agents.reassignAgent(scope(), 'scout', 'scout')).toThrow(/cannot reassign scout to itself/);
        expect(() => agents.reassignAgent(scope(), 'ghost', 'scout')).toThrow(/no agent ghost in app/);
        expect(() => agents.reassignAgent(scope(), 'scout', 'ghost')).toThrow(/no agent ghost in app/);
    });
});

describe('agent terminate', () => {
    test('stops live task and heartbeat runs, releases locks, and marks the agent paused', async () => {
        const agents = service();
        const child = Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 1000)'], {
            stdout: 'ignore',
            stderr: 'ignore',
        });
        const heartbeatChild = Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 1000)'], {
            stdout: 'ignore',
            stderr: 'ignore',
        });
        try {
            await waitUntil(() => pidAlive(child.pid) && pidAlive(heartbeatChild.pid));
            makeIssue('T-1', 'scout', 'todo');
            makeIssue('T-2', 'scout', 'todo');
            makeIssue('T-3', 'scout', 'todo');
            const issues = newIssueRepository({ DB: db });
            const owner = `pid:${child.pid}:run:T-1`;
            issues.checkout('app', 'T-1', owner);
            const runs = newRunRepository({ DB: db });
            const taskRun = runs.create({
                project: 'app',
                task: 'T-1',
                state: 'building',
                step: 'builder round 1',
                branch: 'akoso/t-1',
                worktree: join(root, 'worktrees', 't-1'),
                data: { pid: child.pid },
            });
            const heartbeatRun = runs.create({
                project: 'app',
                task: '',
                kind: 'heartbeat',
                agent: 'scout',
                state: 'running',
                step: 'heartbeat',
                data: { pid: heartbeatChild.pid },
            });
            const passedRun = runs.create({
                project: 'app',
                task: 'T-3',
                state: 'passed',
                step: 'ready to merge',
                data: { verdict: 'PASS' },
            });

            const result = agents.terminateAgent(scope(), 'scout', 'ada');

            expect(result.stoppedRuns).toBe(2);
            expect(result.runIds.sort((a, b) => a - b)).toEqual([taskRun.id, heartbeatRun.id].sort((a, b) => a - b));
            expect(result.pids.sort((a, b) => a - b)).toEqual([child.pid, heartbeatChild.pid].sort((a, b) => a - b));
            expect(result.agent).toMatchObject({ name: 'scout', paused: true });
            expect(agents.get(scope(), 'scout')?.paused).toBe(true);

            const stoppedTask = runs.get(taskRun.id);
            expect(stoppedTask).toMatchObject({ state: 'stopped', step: 'agent terminated' });
            expect(stoppedTask?.finishedAt).not.toBeNull();
            expect(stoppedTask?.data).toMatchObject({
                error: 'agent scout was terminated',
                error_kind: 'stopped',
                terminated_by: 'ada',
            });
            const stoppedHeartbeat = runs.get(heartbeatRun.id);
            expect(stoppedHeartbeat).toMatchObject({ state: 'stopped', step: 'agent terminated' });
            expect(stoppedHeartbeat?.finishedAt).not.toBeNull();
            expect(runs.get(passedRun.id)?.state).toBe('passed');

            expect(issues.require('app', 'T-1')).toMatchObject({ status: 'todo', lockedBy: null });
            expect(issues.require('app', 'T-2')).toMatchObject({ status: 'todo', assignee: 'scout' });
            expect(issues.require('app', 'T-3')).toMatchObject({ status: 'todo', assignee: 'scout' });

            await waitUntil(() => !pidAlive(child.pid) && !pidAlive(heartbeatChild.pid));
            expect(events.map((event) => event.type)).toContain('agent.terminated');
            expect(events.find((event) => event.type === 'agent.terminated')).toMatchObject({
                project: 'app',
                name: 'scout',
                stoppedRuns: 2,
                actor: 'ada',
            });
            const row = db
                .query("SELECT actor, kind, message, data FROM activity WHERE kind = 'agent.terminated'")
                .get() as { actor: string; kind: string; message: string; data: string };
            expect(row).toMatchObject({
                actor: 'ada',
                kind: 'agent.terminated',
                message: 'terminated scout: stopped 2 runs and paused',
            });
            expect(JSON.parse(row.data)).toMatchObject({ agent: 'scout', stoppedRuns: 2 });

            // No lives runs left: terminate is idempotent and keeps the agent paused.
            const again = agents.terminateAgent(scope(), 'scout', 'ada');
            expect(again.stoppedRuns).toBe(0);
            expect(again.agent.paused).toBe(true);
            expect(() => agents.terminateAgent(scope(), 'ghost')).toThrow(/no agent ghost in app/);
        } finally {
            if (pidAlive(child.pid)) killTree(child.pid, true);
            if (pidAlive(heartbeatChild.pid)) killTree(heartbeatChild.pid, true);
        }
    });
});
