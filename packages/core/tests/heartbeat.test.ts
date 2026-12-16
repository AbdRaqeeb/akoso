import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunRequest } from '@akoso/adapter-sdk';
import { formatAgentFile, initProject, loadProject, type ResolvedProject } from '@akoso/config';
import { type Database, openDb } from '@akoso/db';
import mockRunner from '@akoso/runner-mock';
import { runSync } from '@akoso/shared';
import {
    newAgentRepository,
    newAgentService,
    newAgentTools,
    newApprovalRepository,
    newApprovalService,
    newEventBus,
    newIssueServiceFromDb,
    newRegistry,
    newRunRepository,
    newScheduler,
    newSecretServiceFromDb,
    type PipelineContext,
    type Run,
    type Scheduler,
} from '../src';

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
    input: {
        heartbeat_min?: number;
        wake_triggers?: ('assigned' | 'commented' | 'approved')[];
        runner?: string;
        mcp?: Parameters<typeof formatAgentFile>[0]['mcp'];
    } = {}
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
            mcp: input.mcp,
            instructions: 'Watch the board and file follow-ups.',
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

async function waitUntil(check: () => boolean, timeoutMs = 3000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
        if (Date.now() > deadline) throw new Error('timed out waiting for condition');
        await Bun.sleep(10);
    }
}

async function tickAndWaitRun(s: Scheduler, count: number): Promise<Run> {
    await s.tick();
    await waitUntil(() => {
        const list = hbRuns();
        return list.length >= count && list.every(terminal);
    });
    return hbRuns()[0] as Run;
}

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-heartbeat-'));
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
    writeFileSync(join(repo, 'docs', 'PLAN.md'), '# Plan\n');
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-q', '-m', 'init');
    initProject(db, repo, 'app');
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-q', '-m', 'akoso config');

    project = loadProject(repo);
    project.limits.builders = 0;
    project.limits.verifiers = 0;
    project.limits.auto_merge = false;
    project.limits.autopilot = false;
    project.commands.checks = [];
    project.commands.setup = [];

    const registry = newRegistry();
    registry.registerRunner(mockRunner);
    runsRoot = join(root, 'runs');
    ctx = { db, registry, project, bus: newEventBus(), runsRoot };
    now = Date.parse('2030-01-01T00:00:00Z');
});

afterEach(async () => {
    await Promise.all(schedulers.map((s) => s.shutdown()));
    schedulers = [];
    db.close(true);
    process.env = saved;
    rmSync(root, { recursive: true, force: true });
});

describe('heartbeats', () => {
    test('periodic wake creates a kind=heartbeat run with no task and a prompt of issues, comments and decisions', async () => {
        writeScout({ heartbeat_min: 30 });
        const issues = newIssueServiceFromDb({ DB: db });
        issues.create({
            project: 'app',
            key: 'T-1',
            title: 'Login bug',
            status: 'backlog',
            assignee: 'scout',
        });
        issues.comment('app', 'T-1', {
            author: 'Ada',
            authorKind: 'human',
            body: 'Please check the redirect.',
        });
        const approvals = newApprovalService({ approvals: newApprovalRepository({ DB: db }) });
        const approval = approvals.create({
            project: 'app',
            kind: 'plan',
            subject: 'goal:7',
            requestedBy: 'Ada',
            payload: { agent: 'scout', issueKeys: ['T-1'], summary: 'Ship login' },
        });
        approvals.decide(approval.id, { status: 'approved', decidedBy: 'Ada', note: 'Looks good' });

        const s = scheduler();
        const run = await tickAndWaitRun(s, 1);
        expect(run).toMatchObject({
            project: 'app',
            task: '',
            kind: 'heartbeat',
            agent: 'scout',
            state: 'done',
        });
        expect(run.data.reasons).toEqual(['heartbeat']);
        expect(run.artifactDir).toContain(join('heartbeats', 'scout', String(run.id)));

        const prompt = readFileSync(join(run.artifactDir as string, 'heartbeat.md'), 'utf8');
        expect(prompt).toContain('T-1');
        expect(prompt).toContain('Login bug');
        expect(prompt).toContain('Please check the redirect.');
        expect(prompt).toContain('Looks good');
        expect(prompt).toContain('Watch the board');
        expect(prompt).toContain('periodic heartbeat');
        const mockFile = readFileSync(join(run.artifactDir as string, 'akoso-mock', 'scout.md'), 'utf8');
        expect(mockFile).toContain('Login bug');
        // Heartbeat mock never writes into the project checkout.
        expect(existsSync(join(repo, 'akoso-mock'))).toBe(false);

        await s.tick();
        await Bun.sleep(25);
        expect(hbRuns()).toHaveLength(1);

        now += 29 * 60_000;
        await s.tick();
        await Bun.sleep(25);
        expect(hbRuns()).toHaveLength(1);

        now += 60_000;
        const second = await tickAndWaitRun(s, 2);
        expect(second.id).toBeGreaterThan(run.id);
        expect(second.agent).toBe('scout');
    });

    test('wake triggers fire once for assigned, commented and approved events', async () => {
        writeScout({ wake_triggers: ['assigned', 'commented', 'approved'] });
        const issues = newIssueServiceFromDb({ DB: db });
        const approvals = newApprovalService({ approvals: newApprovalRepository({ DB: db }) });
        const s = scheduler();

        await s.tick();
        await Bun.sleep(25);
        expect(hbRuns()).toHaveLength(0);

        // assigned
        issues.create({
            project: 'app',
            key: 'T-1',
            title: 'First assigned issue',
            status: 'backlog',
            assignee: 'scout',
        });
        let run = await tickAndWaitRun(s, 1);
        expect(run.data.reasons).toEqual(['assigned']);
        expect(run.state).toBe('done');
        await s.tick();
        await Bun.sleep(25);
        now += 60_000;
        await s.tick();
        await Bun.sleep(25);
        expect(hbRuns()).toHaveLength(1);

        // commented (a human comment fires once; the agent's own comment does not)
        issues.comment('app', 'T-1', { author: 'Ada', authorKind: 'human', body: 'New comment here.' });
        run = await tickAndWaitRun(s, 2);
        expect(run.data.reasons).toEqual(['commented']);
        const prompt = readFileSync(join(run.artifactDir as string, 'heartbeat.md'), 'utf8');
        expect(prompt).toContain('New comment here.');
        await s.tick();
        await Bun.sleep(25);
        expect(hbRuns()).toHaveLength(2);

        issues.comment('app', 'T-1', { author: 'scout', authorKind: 'agent', body: 'Self note' });
        await s.tick();
        await Bun.sleep(25);
        expect(hbRuns()).toHaveLength(2);

        // an approval for someone else does not wake this agent
        const other = approvals.create({
            project: 'app',
            kind: 'plan',
            subject: 'goal:1',
            requestedBy: 'Ada',
            payload: { agent: 'someone-else' },
        });
        approvals.decide(other.id, { status: 'approved', decidedBy: 'Ada' });
        await s.tick();
        await Bun.sleep(25);
        expect(hbRuns()).toHaveLength(2);

        // approved (related through the assigned issue)
        const related = approvals.create({
            project: 'app',
            kind: 'plan',
            subject: 'goal:9',
            requestedBy: 'Ada',
            payload: { agent: 'lead', issueKeys: ['T-1'], summary: 'Plan ready' },
        });
        approvals.decide(related.id, { status: 'approved', decidedBy: 'Ada', note: 'Go ahead' });
        run = await tickAndWaitRun(s, 3);
        expect(run.data.reasons).toEqual(['approved']);
        const decisionPrompt = readFileSync(join(run.artifactDir as string, 'heartbeat.md'), 'utf8');
        expect(decisionPrompt).toContain('Go ahead');
        expect(decisionPrompt).toContain('Plan ready');
        await s.tick();
        await Bun.sleep(25);
        expect(hbRuns()).toHaveLength(3);
    });

    test('one wake at a time per agent, paused agents skipped, and the over-budget hook honored', async () => {
        writeScout({ heartbeat_min: 1 });
        process.env.AKOSO_MOCK_DELAY = '0.25';
        const s = scheduler();
        await s.tick();
        await waitUntil(() => hbRuns().length === 1);
        expect(hbRuns()[0]?.state).toBe('running');

        now += 60_000;
        await s.tick();
        await Bun.sleep(30);
        expect(hbRuns()).toHaveLength(1);
        await waitUntil(() => terminal(hbRuns()[0] as Run));
        expect(hbRuns()[0]?.state).toBe('done');

        delete process.env.AKOSO_MOCK_DELAY;
        const agents = newAgentService({ agents: newAgentRepository({ DB: db }) });
        const ref = { name: 'app', path: repo };
        agents.setPaused(ref, 'scout', true);
        now += 60_000;
        await s.tick();
        await Bun.sleep(30);
        expect(hbRuns()).toHaveLength(1);

        agents.setPaused(ref, 'scout', false);
        now += 60_000;
        await tickAndWaitRun(s, 2);

        const budgeted = scheduler({ overBudget: (agent) => agent.name === 'scout' });
        now += 60_000;
        await budgeted.tick();
        await Bun.sleep(30);
        expect(hbRuns()).toHaveLength(2);
    });

    test('heartbeat runs can use the agent tools to file an issue without a task', async () => {
        ctx.registry.registerRunner({
            ...mockRunner,
            id: 'acting',
            start: (req) => {
                if (req.role === 'heartbeat') {
                    const tools = newAgentTools({ DB: db, env: req.env });
                    tools.newIssue({
                        title: 'Follow-up from heartbeat',
                        body: 'Noticed in wake',
                        labels: ['follow-up'],
                    });
                }
                return mockRunner.start(req);
            },
        } as typeof mockRunner);
        writeScout({ heartbeat_min: 1, runner: 'acting' });
        const s = scheduler();
        const run = await tickAndWaitRun(s, 1);
        expect(run.state).toBe('done');

        const issues = newIssueServiceFromDb({ DB: db });
        const created = issues.list({ project: 'app' }).find((issue) => issue.title === 'Follow-up from heartbeat');
        expect(created).toMatchObject({
            status: 'todo',
            source: 'agent',
            createdBy: 'scout',
            body: 'Noticed in wake',
            labels: ['follow-up'],
            sourceRef: `run:${run.id}`,
        });

        const tools = newAgentTools({
            DB: db,
            env: { AKOSO_PROJECT: 'app', AKOSO_RUN_ID: String(run.id), AKOSO_AGENT: 'scout' },
        });
        expect(() => tools.comment('no task here')).toThrow(/heartbeat run has no task/);

        issues.create({ project: 'app', key: 'T-2', title: 'Target issue', status: 'backlog' });
        const targeted = newAgentTools({
            DB: db,
            env: { AKOSO_PROJECT: 'app', AKOSO_RUN_ID: String(run.id), AKOSO_AGENT: 'scout', AKOSO_TASK: 'T-2' },
        });
        const comment = targeted.comment('Heartbeat note');
        expect(comment).toMatchObject({ author: 'scout', authorKind: 'agent', body: 'Heartbeat note' });
    });

    test('heartbeat runs receive the named agent mcp servers with secrets resolved', async () => {
        await newSecretServiceFromDb({ DB: db }).set({ project: 'app', name: 'HB_TOKEN', value: 'hb-secret-9' });
        let seenMcp: RunRequest['mcp'];
        ctx.registry.registerRunner({
            ...mockRunner,
            id: 'acting-mcp',
            start: (req) => {
                seenMcp = req.mcp;
                return mockRunner.start(req);
            },
        } as typeof mockRunner);
        writeScout({
            heartbeat_min: 30,
            runner: 'acting-mcp',
            mcp: {
                github: {
                    command: 'npx',
                    args: ['-y', 'server', `\${secret:HB_TOKEN}`],
                    env: { TOKEN: `\${secret:HB_TOKEN}` },
                },
            },
        });
        const s = scheduler();
        const run = await tickAndWaitRun(s, 1);
        expect(run.state).toBe('done');
        expect(seenMcp).toEqual({
            github: {
                command: 'npx',
                args: ['-y', 'server', 'hb-secret-9'],
                env: { TOKEN: 'hb-secret-9' },
            },
        });
    });
});
