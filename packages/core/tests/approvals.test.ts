import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initProject, loadProject, type ResolvedProject } from '@akoso/config';
import { type Database, openDb } from '@akoso/db';
import mockRunner from '@akoso/runner-mock';
import { isAppError, runSync } from '@akoso/shared';
import {
    createRepositories,
    newActivityRepository,
    newAgentService,
    newApprovalDecisionService,
    newApprovalRepository,
    newApprovalService,
    newBudgetServiceFromDb,
    newCostRepository,
    newEventBus,
    newGoalServiceFromDb,
    newIssueServiceFromDb,
    newPlanService,
    newRegistry,
    newRunRepository,
    newScheduler,
    type PipelineContext,
    runTask,
    type Scheduler,
} from '../src';

let root: string;
let saved: NodeJS.ProcessEnv;
let db: Database;
let repo: string;
let project: ResolvedProject;
let ctx: PipelineContext;
let runsRoot: string;
let schedulers: Scheduler[] = [];

function sh(cwd: string, ...args: string[]) {
    const result = runSync(['git', '-C', cwd, ...args]);
    if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
}

function coordinator(bus = newEventBus()) {
    return newApprovalDecisionService({
        db,
        repo: createRepositories(db),
        registry: ctx.registry,
        bus,
        runsRoot,
    });
}

function writeLeadRunner(): void {
    rmSync(join(repo, '.akoso', 'agents', 'lead.md'), { force: true });
    const cfg = loadProject(repo);
    cfg.agents.lead = { runner: 'mock', model: '', timeout_min: 5 };
    writeFileSync(join(repo, '.akoso', 'config.json'), `${JSON.stringify(cfg, null, 4)}\n`);
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-q', '-m', 'test lead config');
}

async function waitUntil(check: () => boolean, timeoutMs = 4000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
        if (Date.now() > deadline) throw new Error('timed out waiting for condition');
        await Bun.sleep(10);
    }
}

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-approvals-'));
    saved = { ...process.env };
    process.env.XDG_CONFIG_HOME = join(root, 'config');
    process.env.XDG_DATA_HOME = join(root, 'data');
    process.env.LOCALAPPDATA = join(root, 'local');
    delete process.env.AKOSO_MOCK;
    delete process.env.AKOSO_MOCK_PLAN;
    delete process.env.AKOSO_MOCK_AGENTS;
    delete process.env.AKOSO_MOCK_DELAY;
    delete process.env.AKOSO_MOCK_ASK;
    db = openDb(join(root, 'test.db'));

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

    const cfg = loadProject(repo);
    cfg.tasks.source = 'native';
    cfg.tasks.file = '';
    cfg.commands.checks = [];
    cfg.commands.setup = [];
    cfg.limits.auto_merge = false;
    cfg.limits.builders = 0;
    cfg.limits.verifiers = 0;
    cfg.limits.requeue_attempts = 0;
    for (const role of ['builder', 'verifier', 'researcher', 'lead'] as const) {
        cfg.agents[role] = { runner: 'mock', model: '', timeout_min: 1 };
    }
    writeFileSync(join(repo, '.akoso', 'config.json'), `${JSON.stringify(cfg, null, 4)}\n`);
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-q', '-m', 'test config');
    writeLeadRunner();

    project = loadProject(repo);
    for (const role of ['builder', 'verifier', 'researcher', 'lead'] as const) {
        project.agents[role] = { runner: 'mock', model: '', timeout_min: 1 };
    }
    const registry = newRegistry();
    registry.registerRunner(mockRunner);
    runsRoot = join(root, 'runs');
    ctx = { db, registry, project, bus: newEventBus(), runsRoot };
});

afterEach(async () => {
    await Promise.all(schedulers.map((scheduler) => scheduler.shutdown()));
    schedulers = [];
    db.close(true);
    process.env = saved;
    rmSync(root, { recursive: true, force: true });
});

describe('approval decisions', () => {
    test('plan approvals: approve moves drafts, revise needs a note, reject leaves drafts', async () => {
        const goals = newGoalServiceFromDb({ DB: db });
        const repoService = createRepositories(db);
        const plans = newPlanService({
            db,
            repo: repoService,
            registry: ctx.registry,
            runsRoot,
        });
        const decide = coordinator();

        const reviseGoal = goals.create({ project: 'app', title: 'Revise me' });
        const revisedPlan = await plans.planGoal({ goalId: reviseGoal.id, actor: 'alice', requestedBy: 'alice' });
        expect(revisedPlan.approval.payload.requesterAgent).toBe('lead');
        await expect(
            decide.decide(revisedPlan.approvalId, { decision: 'revise', note: '  ', decidedBy: 'ada' })
        ).rejects.toThrow(/note/);
        const revised = await decide.decide(revisedPlan.approvalId, {
            decision: 'revise',
            note: 'split the build task',
            decidedBy: 'ada',
        });
        expect(revised.approval).toMatchObject({
            status: 'revision',
            note: 'split the build task',
            decidedBy: 'ada',
        });
        expect(revised.approval.decidedAt).toBeTruthy();
        expect(revised.effects.wakeAgent).toBe('lead');
        for (const issue of newIssueServiceFromDb({ DB: db }).list({ goalId: reviseGoal.id })) {
            expect(issue.status).toBe('backlog');
            expect(issue.labels).toContain('draft');
        }
        expect(newActivityRepository({ DB: db }).list({ project: 'app', limit: 10 })[0]).toMatchObject({
            kind: 'approval.decided',
            actor: 'ada',
            data: { approvalId: revisedPlan.approvalId, decision: 'revise', note: 'split the build task' },
        });
        await expect(decide.decide(revisedPlan.approvalId, { decision: 'approve', decidedBy: 'ada' })).rejects.toThrow(
            /already revision/
        );

        const approveGoal = goals.create({ project: 'app', title: 'Approve me' });
        const approvePlan = await plans.planGoal({ goalId: approveGoal.id, actor: 'alice', requestedBy: 'alice' });
        const approved = await decide.decide(approvePlan.approvalId, {
            decision: 'approve',
            note: 'looks good',
            decidedBy: 'bob',
        });
        expect(approved.approval).toMatchObject({
            status: 'approved',
            decidedBy: 'bob',
            note: 'looks good',
        });
        expect(approved.effects.issues?.map((issue) => issue.status)).toEqual(['todo', 'todo', 'todo']);
        for (const issue of newIssueServiceFromDb({ DB: db }).list({ goalId: approveGoal.id })) {
            expect(issue.status).toBe('todo');
            expect(issue.labels).not.toContain('draft');
        }
        const activity = newActivityRepository({ DB: db }).list({ project: 'app', limit: 20 });
        expect(activity.some((item) => item.kind === 'goal.approved' && item.actor === 'bob')).toBe(true);

        const rejectGoal = goals.create({ project: 'app', title: 'Reject me' });
        const rejectPlan = await plans.planGoal({ goalId: rejectGoal.id, actor: 'alice' });
        const rejected = await decide.decide(rejectPlan.approvalId, {
            decision: 'reject',
            note: 'not now',
            decidedBy: 'bob',
        });
        expect(rejected.approval).toMatchObject({ status: 'rejected', note: 'not now', decidedBy: 'bob' });
        expect(rejected.effects.issues).toEqual([]);
        expect(
            newIssueServiceFromDb({ DB: db })
                .list({ goalId: rejectGoal.id })
                .every((i) => i.status === 'backlog')
        ).toBe(true);
    });

    test('agent approvals: approve writes .akoso/agents/<name>.md and syncs the DB; reject/revise write nothing', async () => {
        const repoService = createRepositories(db);
        const approvals = newApprovalService({ approvals: repoService.approvals, bus: ctx.bus });
        const decide = coordinator();

        const make = (name: string) =>
            approvals.create({
                project: 'app',
                kind: 'agent',
                subject: `agent:${name}`,
                requestedBy: 'alice',
                payload: {
                    project: 'app',
                    name,
                    role: 'verifier',
                    runner: 'mock',
                    model: 'security-model',
                    skills: ['security', 'api'],
                    manager: 'lead',
                    timeout_min: 20,
                    heartbeat_min: 15,
                    wake_on: ['assigned', 'commented', 'approved'],
                    instructions: 'Review changes for security issues.',
                    requesterAgent: 'lead',
                    summary: `Create agent ${name}`,
                },
            });

        const approved = make('security-reviewer');
        const result = await decide.decide(approved.id, { decision: 'approve', note: 'welcome', decidedBy: 'ada' });
        expect(result.effects.file).toBe('.akoso/agents/security-reviewer.md');
        expect(result.effects.agent?.name).toBe('security-reviewer');
        const file = join(repo, '.akoso', 'agents', 'security-reviewer.md');
        expect(existsSync(file)).toBe(true);
        const text = readFileSync(file, 'utf8');
        expect(text).toContain('role: verifier');
        expect(text).toContain('runner: mock');
        expect(text).toContain('model: security-model');
        expect(text).toContain('timeout_min: 20');
        expect(text).toContain('heartbeat: 15');
        expect(text).toContain('wake_on: [assigned, commented, approved]');
        expect(text).toContain('Review changes for security issues.');
        const agents = newAgentService({ agents: repoService.agents });
        expect(agents.get({ name: 'app', path: repo }, 'security-reviewer')).toMatchObject({
            role: 'verifier',
            runner: 'mock',
            model: 'security-model',
            skills: ['security', 'api'],
            manager: 'lead',
            timeoutMin: 20,
            heartbeatMin: 15,
            wakeTriggers: ['assigned', 'commented', 'approved'],
            source: 'file',
        });
        expect(
            newActivityRepository({ DB: db })
                .list({ project: 'app', limit: 20 })
                .some((item) => item.kind === 'agent.created' && item.actor === 'ada')
        ).toBe(true);

        const rejected = make('rejected-agent');
        const rejectedResult = await decide.decide(rejected.id, {
            decision: 'reject',
            note: 'not needed yet',
            decidedBy: 'ada',
        });
        expect(rejectedResult.approval).toMatchObject({ status: 'rejected', note: 'not needed yet' });
        expect(existsSync(join(repo, '.akoso', 'agents', 'rejected-agent.md'))).toBe(false);

        const revised = make('revised-agent');
        const revisedResult = await decide.decide(revised.id, {
            decision: 'revise',
            note: 'drop the manager',
            decidedBy: 'ada',
        });
        expect(revisedResult.approval).toMatchObject({
            status: 'revision',
            note: 'drop the manager',
            decidedBy: 'ada',
        });
        expect(revisedResult.effects.wakeAgent).toBe('lead');
        expect(existsSync(join(repo, '.akoso', 'agents', 'revised-agent.md'))).toBe(false);

        // Approving a proposal whose file already exists refuses before deciding.
        const duplicate = make('builder');
        try {
            await decide.decide(duplicate.id, { decision: 'approve', decidedBy: 'ada' });
            throw new Error('expected conflict');
        } catch (error) {
            expect(isAppError(error, 'approval/conflict')).toBe(true);
        }
        expect(repoService.approvals.require(duplicate.id).status).toBe('pending');
    });

    test('budget override approvals apply only when approved', async () => {
        const month = new Date().toISOString().slice(0, 7);
        newCostRepository({ DB: db }).insertHistory({
            ts: `${month}-05T10:00:00+00:00`,
            project: 'app',
            task: 'T-1',
            agent: 'builder',
            runner: 'mock',
            model: 'm',
            costUsd: 6,
        });
        const budgets = newBudgetServiceFromDb({ DB: db, bus: ctx.bus });
        const budget = budgets.set({ scope: 'project', target: 'app', monthlyCapUsd: 5 }, 'ada');
        expect(budgets.isOverBudget('project', 'app')).toBe(true);
        const decide = coordinator();

        const first = budgets.requestOverride(budget.id, 'alice');
        const rejected = await decide.decide(first.id, { decision: 'reject', note: 'too expensive', decidedBy: 'ada' });
        expect(rejected.approval.status).toBe('rejected');
        expect(budgets.status().find((item) => item.id === budget.id)).toMatchObject({
            state: 'exceeded',
            overridden: false,
        });

        const second = budgets.requestOverride(budget.id, 'alice');
        expect(second.id).not.toBe(first.id);
        const approved = await decide.decide(second.id, { decision: 'approve', decidedBy: 'ada' });
        expect(approved.approval).toMatchObject({ status: 'approved', decidedBy: 'ada' });
        expect(budgets.status().find((item) => item.id === budget.id)).toMatchObject({
            state: 'overridden',
            overridden: true,
            approvalId: second.id,
        });
    });
});

describe('merge approvals', () => {
    test('auto_merge false records one pending merge approval, scheduler skips it, approve merges', async () => {
        const issues = newIssueServiceFromDb({ DB: db });
        issues.create({ project: 'app', title: 'Login form', status: 'todo', assignee: 'lead' });
        const run = await runTask(ctx, 'T-1');
        expect(run.state).toBe('passed');
        expect(run.state).toBe('passed');
        expect(run.data.merge_approval_id).toBeNumber();

        const approvals = newApprovalRepository({ DB: db });
        const pending = approvals.list({ project: 'app', kind: 'merge', status: 'pending' });
        expect(pending).toHaveLength(1);
        expect(pending[0]).toMatchObject({
            project: 'app',
            kind: 'merge',
            subject: 'issue:T-1',
            status: 'pending',
            requestedBy: 'lead',
            payload: {
                project: 'app',
                runId: run.id,
                issueKey: 'T-1',
                task: 'T-1',
                agent: 'lead',
                requesterAgent: 'lead',
            },
        });
        expect(issues.require('app', 'T-1').status).toBe('in_review');

        // Even if a scheduler is configured with auto_merge on, a pending merge approval blocks the merge lane.
        const autoCtx: PipelineContext = {
            ...ctx,
            project: { ...project, limits: { ...project.limits, auto_merge: true } },
        };
        const scheduler = newScheduler(() => autoCtx, { once: true, intervalMs: 5 });
        schedulers.push(scheduler);
        await scheduler.tick();
        expect(newRunRepository({ DB: db }).get(run.id)?.state).toBe('passed');
        expect(issues.require('app', 'T-1').status).toBe('in_review');

        const approvalId = pending[0]?.id;
        expect(approvalId).toBeDefined();
        const result = await coordinator().decide(approvalId as number, {
            decision: 'approve',
            note: 'ship it',
            decidedBy: 'ada',
        });
        expect(result.approval).toMatchObject({ status: 'approved', decidedBy: 'ada', note: 'ship it' });
        expect(result.effects.run?.state).toBe('merged');
        expect(newRunRepository({ DB: db }).get(run.id)?.state).toBe('merged');
        expect(issues.require('app', 'T-1').status).toBe('done');
        expect(sh(repo, 'log', '--format=%s', '-1')).toContain('(T-1)');
        expect(sh(repo, 'status', '--porcelain')).toBe('');
    });

    test('reject/revise mark the run needs-human, block the issue, post the note and wake the requester', async () => {
        const issues = newIssueServiceFromDb({ DB: db });
        issues.create({ project: 'app', title: 'Rejected task', status: 'todo', assignee: 'lead' });
        const rejectedRun = await runTask(ctx, 'T-1');
        expect(rejectedRun.state).toBe('passed');
        const rejectedApproval = newApprovalRepository({ DB: db }).list({
            project: 'app',
            kind: 'merge',
            status: 'pending',
            subject: 'issue:T-1',
        })[0];
        if (!rejectedApproval) throw new Error('expected pending merge approval for T-1');
        const decide = coordinator();
        const rejected = await decide.decide(rejectedApproval.id, {
            decision: 'reject',
            note: 'not ready to merge',
            decidedBy: 'ada',
        });
        expect(rejected.approval.status).toBe('rejected');
        expect(rejected.effects.run).toMatchObject({
            state: 'needs-human',
            step: 'approval: merge rejected',
            data: { error: 'not ready to merge' },
        });
        expect(issues.require('app', 'T-1').status).toBe('blocked');
        expect(issues.require('app', 'T-1').blockedReason).toContain('not ready to merge');
        expect(issues.comments('app', 'T-1').at(-1)?.body).toContain('not ready to merge');
        expect(sh(repo, 'log', '--format=%s', '-1')).not.toContain('(T-1)');

        // The scheduler's next tick wakes the requester agent with the decision and note.
        let heartbeats = newRunRepository({ DB: db }).list({ project: 'app', kind: 'heartbeat' });
        expect(heartbeats).toHaveLength(0);
        const scheduler = newScheduler(() => ctx, { once: false, intervalMs: 5, heartbeatsPerTick: 10 });
        schedulers.push(scheduler);
        await scheduler.tick();
        await waitUntil(() => {
            const list = newRunRepository({ DB: db }).list({ project: 'app', kind: 'heartbeat' });
            return list.length >= 1 && list.every((item) => ['done', 'failed', 'stopped'].includes(item.state));
        });
        heartbeats = newRunRepository({ DB: db }).list({ project: 'app', kind: 'heartbeat' });
        expect(heartbeats[0]).toMatchObject({ kind: 'heartbeat', agent: 'lead', state: 'done' });
        expect(heartbeats[0]?.data.reasons).toContain('approved');
        const prompt = readFileSync(join(heartbeats[0]?.artifactDir as string, 'heartbeat.md'), 'utf8');
        expect(prompt).toContain('not ready to merge');
        expect(prompt).toContain('rejected');

        issues.create({ project: 'app', title: 'Needs revision', status: 'todo', assignee: 'lead' });
        const revisedRun = await runTask(ctx, 'T-2');
        expect(revisedRun.state).toBe('passed');
        const revisedApproval = newApprovalRepository({ DB: db }).list({
            project: 'app',
            kind: 'merge',
            status: 'pending',
            subject: 'issue:T-2',
        })[0];
        if (!revisedApproval) throw new Error('expected pending merge approval for T-2');
        await expect(decide.decide(revisedApproval.id, { decision: 'revise', decidedBy: 'ada' })).rejects.toThrow(
            /note/
        );
        const revised = await decide.decide(revisedApproval.id, {
            decision: 'revise',
            note: 'add a test first',
            decidedBy: 'ada',
        });
        expect(revised.approval).toMatchObject({
            status: 'revision',
            note: 'add a test first',
            decidedBy: 'ada',
        });
        expect(revised.effects.run).toMatchObject({
            state: 'needs-human',
            step: 'approval: merge revise requested',
            data: { error: 'add a test first' },
        });
        expect(issues.require('app', 'T-2').status).toBe('blocked');
        expect(issues.comments('app', 'T-2').at(-1)?.body).toContain('add a test first');

        await scheduler.tick();
        await waitUntil(() => {
            const list = newRunRepository({ DB: db }).list({ project: 'app', kind: 'heartbeat' });
            return list.length >= 2 && list.every((item) => ['done', 'failed', 'stopped'].includes(item.state));
        });
        const secondPrompt = readFileSync(
            join(
                newRunRepository({ DB: db }).list({ project: 'app', kind: 'heartbeat' })[0]?.artifactDir as string,
                'heartbeat.md'
            ),
            'utf8'
        );
        expect(secondPrompt).toContain('add a test first');
        expect(secondPrompt).toContain('revision requested');
    });
});
