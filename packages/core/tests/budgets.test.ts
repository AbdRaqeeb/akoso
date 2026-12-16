import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatAgentFile, initProject, loadProject, type ResolvedProject } from '@akoso/config';
import { type Database, openDb } from '@akoso/db';
import mockRunner from '@akoso/runner-mock';
import { isAppError, nowIso, runSync } from '@akoso/shared';
import {
    diagnoseProject,
    getProblem,
    newActivityRepository,
    newAgentRepository,
    newApprovalRepository,
    newApprovalService,
    newBudgetServiceFromDb,
    newCostRepository,
    newEventBus,
    newIssueServiceFromDb,
    newRegistry,
    newRunRepository,
    newScheduler,
    type PipelineContext,
    problemDetail,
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
let events: { type: string; [key: string]: unknown }[];
let bus: ReturnType<typeof newEventBus>;
let schedulers: Scheduler[];

function sh(cwd: string, ...args: string[]) {
    const result = runSync(['git', '-C', cwd, ...args]);
    if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
}

function addProject(name: string): void {
    const at = nowIso();
    db.run('INSERT OR IGNORE INTO projects (name, path, created_at, updated_at) VALUES (?, ?, ?, ?)', [
        name,
        join(root, name),
        at,
        at,
    ]);
}

function seedCost(input: {
    ts?: string;
    project?: string;
    task?: string | null;
    agent?: string | null;
    costUsd: number;
    tokens?: number;
}) {
    newCostRepository({ DB: db }).insertHistory({
        ts: input.ts ?? '2026-12-05T10:00:00+00:00',
        project: input.project ?? 'p1',
        task: input.task === undefined ? 'T-1' : input.task,
        agent: input.agent === undefined ? 'builder' : input.agent,
        runner: 'mock',
        model: 'm1',
        inputTokens: input.tokens ?? 100,
        outputTokens: 10,
        cacheTokens: 0,
        costUsd: input.costUsd,
    });
}

const budgets = () => newBudgetServiceFromDb({ DB: db, bus });
const approvals = () => newApprovalService({ approvals: newApprovalRepository({ DB: db }) });

const track = (scheduler: Scheduler) => {
    schedulers.push(scheduler);
    return scheduler;
};

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-budgets-'));
    saved = { ...process.env };
    process.env.XDG_CONFIG_HOME = join(root, 'config');
    process.env.XDG_DATA_HOME = join(root, 'data');
    process.env.LOCALAPPDATA = join(root, 'local');
    delete process.env.AKOSO_MOCK_DELAY;
    delete process.env.AKOSO_MOCK_ASK;
    delete process.env.AKOSO_MOCK_FAIL_FIRST;
    db = openDb(join(root, 'a.db'));
    addProject('p1');
    addProject('p2');

    repo = join(root, 'app');
    mkdirSync(join(repo, 'docs'), { recursive: true });
    sh(root, 'init', '-q', '-b', 'main', repo);
    sh(repo, 'config', 'user.email', 't@example.com');
    sh(repo, 'config', 'user.name', 't');
    writeFileSync(join(repo, 'README.md'), '# app\n');
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-q', '-m', 'init');
    initProject(db, repo, 'app');
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-q', '-m', 'akoso config');

    project = loadProject(repo);
    project.commands.checks = [];
    project.commands.setup = [];
    project.limits.builders = 1;
    project.limits.verifiers = 0;
    project.limits.auto_merge = false;
    project.limits.requeue_attempts = 0;
    for (const role of ['builder', 'verifier', 'researcher'] as const) {
        project.agents[role] = { runner: 'mock', model: '', timeout_min: 1 };
    }
    const registry = newRegistry();
    registry.registerRunner(mockRunner);
    runsRoot = join(root, 'runs');
    events = [];
    bus = newEventBus();
    bus.on('budget.warning', (event) => {
        events.push(event as unknown as { type: string; [key: string]: unknown });
    });
    bus.on('budget.exceeded', (event) => {
        events.push(event as unknown as { type: string; [key: string]: unknown });
    });
    ctx = { db, registry, project, bus, runsRoot };
    now = Date.parse('2026-12-15T12:00:00Z');
    schedulers = [];
});

afterEach(async () => {
    await Promise.all(schedulers.map((scheduler) => scheduler.shutdown()));
    db.close(true);
    process.env = saved;
    rmSync(root, { recursive: true, force: true });
});

async function waitUntil(check: () => boolean, timeoutMs = 3000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
        if (Date.now() > deadline) throw new Error('timed out waiting for condition');
        await Bun.sleep(10);
    }
}

describe('budget service', () => {
    test('CRUD, status spend per scope, percent thresholds and validation', () => {
        seedCost({ project: 'p1', agent: 'scout', costUsd: 4, tokens: 100 });
        seedCost({ project: 'p2', agent: 'scout', costUsd: 4, tokens: 100 });
        seedCost({ project: 'p1', agent: 'builder', costUsd: 2, tokens: 50 });
        const service = budgets();

        const projectBudget = service.set({ scope: 'project', target: 'p1', monthlyCapUsd: 5 }, 'ada');
        expect(projectBudget).toMatchObject({
            scope: 'project',
            target: 'p1',
            monthlyCapUsd: 5,
            enabled: true,
            createdBy: 'ada',
        });
        const agentBudget = service.set({ scope: 'agent', target: 'scout', monthlyCapUsd: 10 }, 'ada');
        const portfolioBudget = service.set({ scope: 'portfolio', target: 'default', monthlyCapUsd: 10 }, 'ada');

        const statuses = service.status(now);
        const byId = new Map(statuses.map((item) => [item.id, item]));
        expect(byId.get(projectBudget.id)).toMatchObject({
            period: '2026-12',
            spendUsd: 6,
            capUsd: 5,
            percent: 120,
            state: 'exceeded',
            overridden: false,
            tokensTotal: 170,
        });
        expect(byId.get(agentBudget.id)).toMatchObject({
            spendUsd: 8,
            capUsd: 10,
            percent: 80,
            state: 'warning',
        });
        expect(byId.get(portfolioBudget.id)).toMatchObject({
            spendUsd: 10,
            capUsd: 10,
            percent: 100,
            state: 'exceeded',
        });

        // Upserting the same scope+target updates the cap instead of duplicating.
        const raised = service.set({ scope: 'project', target: 'p1', monthlyCapUsd: 7 }, 'grace');
        expect(raised.id).toBe(projectBudget.id);
        expect(raised).toMatchObject({ monthlyCapUsd: 7, createdBy: 'ada', updatedBy: 'grace' });
        expect(service.list()).toHaveLength(3);
        expect(service.list({ scope: 'agent' }).map((item) => item.id)).toEqual([agentBudget.id]);
        expect(service.status(now).find((item) => item.id === projectBudget.id)?.state).toBe('warning');

        const disabled = service.update(agentBudget.id, { enabled: false }, 'grace');
        expect(disabled.enabled).toBe(false);
        expect(service.status(now).find((item) => item.id === agentBudget.id)?.enabled).toBe(false);
        expect(service.isOverBudget('agent', 'scout', now)).toBe(false);
        expect(service.isOverBudget('project', 'p1', now)).toBe(false);
        expect(service.isOverBudget('portfolio', 'default', now)).toBe(true);
        expect(service.isOverBudget('project', 'p2', now)).toBe(false);

        expect(service.remove(portfolioBudget.id)).toBe(true);
        expect(service.remove(portfolioBudget.id)).toBe(false);
        expect(service.get(portfolioBudget.id)).toBeNull();
        try {
            service.require(999);
            throw new Error('expected require to fail');
        } catch (error) {
            expect(isAppError(error, 'budget/not-found')).toBe(true);
        }
        expect(() => service.set({ scope: 'project', target: ' ', monthlyCapUsd: 5 })).toThrow(/target/);
        expect(() => service.set({ scope: 'project', target: 'p1', monthlyCapUsd: 0 })).toThrow(/positive/);
        expect(() => service.set({ scope: 'nope' as never, target: 'p1', monthlyCapUsd: 5 })).toThrow(/scope/);
    });

    test('evaluate records one 80% warning and one 100% notice per period, with activity and bus events', () => {
        seedCost({ project: 'p1', agent: 'scout', costUsd: 8 });
        const service = budgets();
        const budget = service.set({ scope: 'agent', target: 'scout', monthlyCapUsd: 10 });
        const activity = newActivityRepository({ DB: db });

        const first = service.evaluate(now);
        expect(first.period).toBe('2026-12');
        expect(first.warnings).toHaveLength(1);
        expect(first.exceeded).toHaveLength(0);
        expect(events.map((event) => event.type)).toEqual(['budget.warning']);
        expect(events[0]).toMatchObject({
            budgetId: budget.id,
            scope: 'agent',
            target: 'scout',
            period: '2026-12',
            spendUsd: 8,
            capUsd: 10,
            percent: 80,
        });
        expect(activity.list({ limit: 10 })).toHaveLength(1);
        expect(activity.list({ limit: 10 })[0]).toMatchObject({
            kind: 'budget.warning',
            project: null,
            data: { budgetId: budget.id, scope: 'agent', target: 'scout' },
        });
        expect(service.require(budget.id).warnedPeriod).toBe('2026-12');

        // Same period: no duplicate warning, even as spend crosses 100%.
        seedCost({ project: 'p1', agent: 'scout', costUsd: 2 });
        const second = service.evaluate(now);
        expect(second.warnings).toHaveLength(0);
        expect(second.exceeded).toHaveLength(1);
        expect(events.map((event) => event.type)).toEqual(['budget.warning', 'budget.exceeded']);
        expect(activity.list({ limit: 10 }).map((item) => item.kind)).toEqual(['budget.exceeded', 'budget.warning']);
        expect(service.require(budget.id).exceededPeriod).toBe('2026-12');
        const third = service.evaluate(now);
        expect(third.warnings).toEqual([]);
        expect(third.exceeded).toEqual([]);
        expect(events).toHaveLength(2);

        // A new month warns again once spend reaches the threshold in that month.
        seedCost({ ts: '2027-01-05T10:00:00+00:00', project: 'p1', agent: 'scout', costUsd: 8 });
        const next = service.evaluate(Date.parse('2027-01-10T00:00:00Z'));
        expect(next.period).toBe('2027-01');
        expect(next.warnings).toHaveLength(1);
        expect(events.map((event) => event.type)).toEqual(['budget.warning', 'budget.exceeded', 'budget.warning']);
    });

    test('project budget warning activity carries the project; disabled budgets are skipped', () => {
        seedCost({ project: 'p1', agent: 'builder', costUsd: 8 });
        const service = budgets();
        service.set({ scope: 'project', target: 'p1', monthlyCapUsd: 10 });
        const disabled = service.set({ scope: 'project', target: 'p1', monthlyCapUsd: 10 });
        service.update(disabled.id, { enabled: false });
        const result = service.evaluate(now);
        expect(result.warnings).toEqual([]);
        expect(result.exceeded).toEqual([]);
        service.update(disabled.id, { enabled: true });
        const enabled = service.evaluate(now);
        expect(enabled.warnings).toHaveLength(1);
        expect(newActivityRepository({ DB: db }).list({ limit: 5 })[0]).toMatchObject({
            kind: 'budget.warning',
            project: 'p1',
        });
    });

    test('override goes through a pending budget approval and only an approved one unblocks', () => {
        seedCost({ project: 'p1', agent: 'builder', costUsd: 6 });
        const service = budgets();
        const budget = service.set({ scope: 'project', target: 'p1', monthlyCapUsd: 5 });
        expect(service.isOverBudget('project', 'p1', now)).toBe(true);

        const pending = service.requestOverride(budget.id, 'alice', now);
        expect(pending).toMatchObject({
            project: 'p1',
            kind: 'budget',
            status: 'pending',
            subject: 'budget:project:p1',
            requestedBy: 'alice',
            payload: {
                budgetId: budget.id,
                budgetScope: 'project',
                budgetTarget: 'p1',
                period: '2026-12',
            },
        });
        expect(service.requestOverride(budget.id, 'alice', now).id).toBe(pending.id);
        expect(service.isOverBudget('project', 'p1', now)).toBe(true);

        approvals().decide(pending.id, { status: 'approved', decidedBy: 'ada' });
        expect(service.isOverBudget('project', 'p1', now)).toBe(false);
        const status = service.status(now).find((item) => item.id === budget.id);
        expect(status).toMatchObject({ state: 'overridden', overridden: true, approvalId: pending.id });

        // Overridden means no exceeded activity/event.
        const before = events.length;
        const result = service.evaluate(now);
        expect(result.exceeded).toEqual([]);
        expect(events.slice(before).some((event) => event.type === 'budget.exceeded')).toBe(false);

        // Next month the approved override no longer applies.
        expect(service.isOverBudget('project', 'p1', Date.parse('2027-01-02T00:00:00Z'))).toBe(false);
        seedCost({ ts: '2027-01-05T10:00:00+00:00', project: 'p1', agent: 'builder', costUsd: 6 });
        expect(service.isOverBudget('project', 'p1', Date.parse('2027-01-10T00:00:00Z'))).toBe(true);
    });
});

describe('budget problems', () => {
    test('diagnosis surfaces warning at 80%, exceeded at 100% with actions, and hides overridden budgets', () => {
        seedCost({ project: 'app', agent: 'scout', costUsd: 4.5 });
        seedCost({ project: 'app', agent: 'builder', costUsd: 4.0 });
        const issues = newIssueServiceFromDb({ DB: db });
        issues.create({ project: 'app', title: 'Task', assignee: 'scout', status: 'todo' });
        const service = budgets();
        const projectBudget = service.set({ scope: 'project', target: 'app', monthlyCapUsd: 10 });
        const agentBudget = service.set({ scope: 'agent', target: 'scout', monthlyCapUsd: 5 });
        const portfolioBudget = service.set({ scope: 'portfolio', target: 'default', monthlyCapUsd: 8.5 });

        const input = { db, project, runsRoot, now: () => now };
        let problems = diagnoseProject(input).filter((problem) => problem.kind === 'budget');
        const ids = problems.map((problem) => problem.id).sort();
        expect(ids).toEqual(['app:__budget__', 'app:__budget_agent__:scout', 'app:__budget_portfolio__']);

        const projectProblem = problems.find((problem) => problem.id === 'app:__budget__');
        expect(projectProblem).toMatchObject({
            kind: 'budget',
            state: 'warning',
            actions: ['raise-cap'],
            primary: 'raise-cap',
            budget: {
                budgetId: projectBudget.id,
                scope: 'project',
                target: 'app',
                period: '2026-12',
                state: 'warning',
            },
        });
        expect(projectProblem?.excerpt).toContain('spend: $8.50');
        expect(projectProblem?.excerpt).toContain('cap: $10.00');
        expect(projectProblem?.excerpt).toContain('85%');
        expect(projectProblem?.excerpt).toContain('2026-12');

        const agentProblem = problems.find((problem) => problem.id === 'app:__budget_agent__:scout');
        expect(agentProblem).toMatchObject({
            kind: 'budget',
            state: 'warning',
            budget: { budgetId: agentBudget.id, scope: 'agent', target: 'scout' },
        });

        const portfolioProblem = problems.find((problem) => problem.id === 'app:__budget_portfolio__');
        expect(portfolioProblem).toMatchObject({
            kind: 'budget',
            state: 'exceeded',
            actions: ['raise-cap', 'override-once'],
            primary: 'raise-cap',
            budget: { budgetId: portfolioBudget.id, scope: 'portfolio', target: 'default' },
        });
        expect(portfolioProblem?.headline).toContain('Budget exceeded');

        const detail = problemDetail(input, 'app:__budget__');
        expect(detail.labels['raise-cap']).toBe('Raise cap');
        expect(detail.sections.find((section) => section.label === 'Budget details')?.text).toContain('spend: $8.50');

        // Lower the project cap to 100%: both actions appear and the detail labels override-once.
        service.update(projectBudget.id, { monthlyCapUsd: 8.5 });
        problems = diagnoseProject(input).filter((problem) => problem.kind === 'budget');
        const exceeded = problems.find((problem) => problem.id === 'app:__budget__');
        expect(exceeded).toMatchObject({
            state: 'exceeded',
            actions: ['raise-cap', 'override-once'],
            primary: 'raise-cap',
        });
        expect(problemDetail(input, 'app:__budget__').labels['override-once']).toBe('Override once');

        // Approved override removes the exceeded project problem (no duplicate), while the pending one keeps it.
        const approval = service.requestOverride(projectBudget.id, 'alice', now);
        expect(getProblem(input, 'app:__budget__')).toBeTruthy();
        approvals().decide(approval.id, { status: 'approved', decidedBy: 'ada' });
        problems = diagnoseProject(input).filter((problem) => problem.kind === 'budget');
        expect(problems.some((problem) => problem.id === 'app:__budget__')).toBe(false);
    });

    test('agent budgets only show in projects where the agent exists or is assigned', () => {
        addProject('app');
        seedCost({ project: 'p1', agent: 'ghost', costUsd: 8 });
        const service = budgets();
        service.set({ scope: 'agent', target: 'ghost', monthlyCapUsd: 10 });
        const problems = diagnoseProject({ db, project, runsRoot, now: () => now }).filter(
            (problem) => problem.kind === 'budget'
        );
        expect(problems.some((problem) => problem.id === 'app:__budget_agent__:ghost')).toBe(false);

        newAgentRepository({ DB: db }).upsert('app', {
            name: 'ghost',
            role: 'builder',
            runner: 'mock',
            model: '',
            skills: [],
            manager: null,
            timeoutMin: 5,
            heartbeatMin: 0,
            wakeTriggers: [],
            instructions: '',
            source: 'config',
        });
        const shown = diagnoseProject({ db, project, runsRoot, now: () => now }).filter(
            (problem) => problem.kind === 'budget'
        );
        expect(shown.some((problem) => problem.id === 'app:__budget_agent__:ghost')).toBe(true);
    });
});

describe('scheduler budget blocking', () => {
    const runFor = (task: string): Run | undefined =>
        newRunRepository({ DB: db }).list({ project: 'app', task, limit: 1 })[0];

    test('project budget at 100% stops new builders; raising the cap lets work start again', async () => {
        seedCost({ project: 'app', agent: 'builder', costUsd: 6 });
        const service = budgets();
        const budget = service.set({ scope: 'project', target: 'app', monthlyCapUsd: 5 });
        const issues = newIssueServiceFromDb({ DB: db });
        issues.create({ project: 'app', title: 'Blocked task', status: 'todo' });

        const blocked = track(newScheduler(() => ctx, { once: true, intervalMs: 5, now: () => now }));
        await blocked.run();
        expect(newRunRepository({ DB: db }).list({ project: 'app' })).toEqual([]);
        expect(issues.list({ project: 'app' })[0]?.status).toBe('todo');

        service.update(budget.id, { monthlyCapUsd: 20 });
        const allowed = track(newScheduler(() => ctx, { once: true, intervalMs: 5, now: () => now }));
        await allowed.run();
        const run = runFor('T-1');
        expect(run).toBeTruthy();
        expect(['built', 'passed', 'merged']).toContain(run?.state ?? '');
        expect(service.isOverBudget('project', 'app', now)).toBe(false);
    });

    test('a custom portfolio budget blocks only its projects; an approved override unblocks', async () => {
        const at = nowIso();
        db.run(
            "INSERT INTO portfolios (id, name, description, created_at, updated_at) VALUES ('mobile', 'Mobile', '', ?, ?)",
            [at, at]
        );
        db.run("UPDATE projects SET portfolio_id = 'mobile' WHERE name = 'app'");
        seedCost({ project: 'app', agent: 'builder', costUsd: 6 });
        seedCost({ project: 'p1', agent: 'builder', costUsd: 20 });
        const service = budgets();
        const budget = service.set({ scope: 'portfolio', target: 'mobile', monthlyCapUsd: 5 });
        expect(service.status(now).find((item) => item.id === budget.id)?.spendUsd).toBe(6);
        newIssueServiceFromDb({ DB: db }).create({ project: 'app', title: 'Portfolio task', status: 'todo' });

        const blocked = track(newScheduler(() => ctx, { once: true, intervalMs: 5, now: () => now }));
        await blocked.run();
        expect(newRunRepository({ DB: db }).list({ project: 'app' })).toEqual([]);

        const pending = service.requestOverride(budget.id, 'alice', now);
        const stillBlocked = track(newScheduler(() => ctx, { once: true, intervalMs: 5, now: () => now }));
        await stillBlocked.run();
        expect(newRunRepository({ DB: db }).list({ project: 'app' })).toEqual([]);

        approvals().decide(pending.id, { status: 'approved', decidedBy: 'ada' });
        const allowed = track(newScheduler(() => ctx, { once: true, intervalMs: 5, now: () => now }));
        await allowed.run();
        expect(runFor('T-1')).toBeTruthy();
    });

    test('pending override does not unblock; an approved override does', async () => {
        seedCost({ project: 'app', agent: 'builder', costUsd: 6 });
        const service = budgets();
        const budget = service.set({ scope: 'project', target: 'app', monthlyCapUsd: 5 });
        newIssueServiceFromDb({ DB: db }).create({ project: 'app', title: 'Override task', status: 'todo' });

        const pending = service.requestOverride(budget.id, 'alice', now);
        const stillBlocked = track(newScheduler(() => ctx, { once: true, intervalMs: 5, now: () => now }));
        await stillBlocked.run();
        expect(newRunRepository({ DB: db }).list({ project: 'app' })).toEqual([]);

        approvals().decide(pending.id, { status: 'approved', decidedBy: 'ada' });
        const allowed = track(newScheduler(() => ctx, { once: true, intervalMs: 5, now: () => now }));
        await allowed.run();
        expect(runFor('T-1')).toBeTruthy();
    });

    test('a running lane finishes after the budget is reached, but the next stage is not started', async () => {
        project.limits.verifiers = 1;
        process.env.AKOSO_MOCK_DELAY = '0.3';
        newIssueServiceFromDb({ DB: db }).create({ project: 'app', title: 'Running task', status: 'todo' });
        const service = budgets();
        const budget = service.set({ scope: 'project', target: 'app', monthlyCapUsd: 5 });
        const scheduler = track(newScheduler(() => ctx, { intervalMs: 5, heartbeatsPerTick: 0, now: () => now }));
        const loop = scheduler.run();
        await waitUntil(() => runFor('T-1')?.state === 'building');
        seedCost({ project: 'app', agent: 'builder', costUsd: 6 });
        // The running builder finishes even though the budget is now exceeded.
        await waitUntil(() => runFor('T-1')?.state === 'built');
        await Bun.sleep(100);
        expect(runFor('T-1')?.state).toBe('built');
        expect(newRunRepository({ DB: db }).list({ project: 'app' })).toHaveLength(1);
        expect(service.isOverBudget('project', 'app', now)).toBe(true);

        // Raising the cap lets the waiting verifier start and pass the run.
        service.update(budget.id, { monthlyCapUsd: 20 });
        await waitUntil(() => runFor('T-1')?.state === 'passed');
        scheduler.stop();
        await loop;
    });

    test('agent budget blocks only that agent assigned work, and an approved override unblocks it', async () => {
        seedCost({ project: 'app', agent: 'scout', costUsd: 6 });
        const issues = newIssueServiceFromDb({ DB: db });
        issues.create({ project: 'app', title: 'Scout task', assignee: 'scout', status: 'todo' });
        issues.create({ project: 'app', title: 'Other task', status: 'todo' });
        const service = budgets();
        const budget = service.set({ scope: 'agent', target: 'scout', monthlyCapUsd: 5 });

        const first = track(newScheduler(() => ctx, { once: true, intervalMs: 5, now: () => now }));
        await first.run();
        expect(runFor('T-1')).toBeUndefined();
        expect(runFor('T-2')).toBeTruthy();
        expect(issues.list({ project: 'app' }).find((issue) => issue.key === 'T-1')?.status).toBe('todo');

        const approval = service.requestOverride(budget.id, 'alice', now);
        approvals().decide(approval.id, { status: 'approved', decidedBy: 'ada' });
        const second = track(newScheduler(() => ctx, { once: true, intervalMs: 5, now: () => now }));
        await second.run();
        expect(runFor('T-1')).toBeTruthy();
    });

    test('an over-budget agent heartbeat is skipped until an approved override', async () => {
        project.limits.builders = 0;
        project.limits.verifiers = 0;
        seedCost({ project: 'other', task: null, agent: 'scout', costUsd: 6 });
        mkdirSync(join(repo, '.akoso', 'agents'), { recursive: true });
        writeFileSync(
            join(repo, '.akoso', 'agents', 'scout.md'),
            formatAgentFile({
                role: 'builder',
                runner: 'mock',
                model: '',
                skills: [],
                manager: null,
                timeout_min: 5,
                heartbeat_min: 1,
                wake_triggers: [],
                instructions: 'Watch the board.',
            })
        );
        const service = budgets();
        const budget = service.set({ scope: 'agent', target: 'scout', monthlyCapUsd: 5 });
        const hbRuns = () => newRunRepository({ DB: db }).list({ project: 'app', kind: 'heartbeat' });
        const scheduler = track(newScheduler(() => ctx, { intervalMs: 5, heartbeatsPerTick: 10, now: () => now }));
        await scheduler.tick();
        await Bun.sleep(40);
        expect(hbRuns()).toHaveLength(0);

        const approval = service.requestOverride(budget.id, 'alice', now);
        approvals().decide(approval.id, { status: 'approved', decidedBy: 'ada' });
        await scheduler.tick();
        await waitUntil(() => hbRuns().length === 1 && hbRuns()[0]?.state === 'done');
        expect(hbRuns()).toHaveLength(1);
    });
});
