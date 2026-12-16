import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    newApprovalRepository,
    newApprovalService,
    newBudgetServiceFromDb,
    newCostRepository,
    newIssueServiceFromDb,
} from '@akoso/core';
import { openDb } from '@akoso/db';

let root: string;
let env: Record<string, string>;
const main = join(import.meta.dir, '..', 'src', 'main.ts');
const dbPath = () => join(root, 'cli.db');

beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-approvals-cli-'));
    env = {
        ...(process.env as Record<string, string>),
        XDG_CONFIG_HOME: join(root, 'config'),
        XDG_DATA_HOME: join(root, 'data'),
        XDG_STATE_HOME: join(root, 'state'),
        LOCALAPPDATA: join(root, 'local'),
        AKOSO_DB: dbPath(),
    };
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function cli(extraEnv: Record<string, string>, ...args: string[]) {
    const proc = Bun.spawnSync(['bun', main, ...args], { env: { ...env, ...extraEnv }, cwd: root });
    return { code: proc.exitCode, out: proc.stdout.toString(), err: proc.stderr.toString() };
}

function makeProject(name: string): string {
    const repo = join(root, name);
    mkdirSync(join(repo, 'docs'), { recursive: true });
    Bun.spawnSync(['git', '-C', repo, 'init', '-q', '-b', 'main']);
    Bun.spawnSync(['git', '-C', repo, 'config', 'user.email', 't@e.com']);
    Bun.spawnSync(['git', '-C', repo, 'config', 'user.name', 't']);
    writeFileSync(join(repo, 'README.md'), '# app\n');
    Bun.spawnSync(['git', '-C', repo, 'add', '.']);
    Bun.spawnSync(['git', '-C', repo, 'commit', '-q', '-m', 'init']);
    expect(cli({}, 'init', repo).code).toBe(0);
    return repo;
}

function withDb<T>(fn: (db: ReturnType<typeof openDb>) => T): T {
    const db = openDb(dbPath());
    try {
        return fn(db);
    } finally {
        db.close(true);
    }
}

interface ApprovalRow {
    id: number;
    kind: string;
    status: string;
    subject: string;
    decidedBy: string | null;
    note: string | null;
    requestedBy: string | null;
}

interface DecisionResult {
    approval: ApprovalRow;
    decision: string;
    effects: { file?: string; issues?: { key: string; status: string }[]; run?: { state: string } };
}

test('approvals CLI lists, revises, approves and rejects plan requests with clear errors', () => {
    makeProject('demo');
    makeProject('other');
    const goal = JSON.parse(cli({}, 'goal', 'new', 'Auth', '-p', 'demo', '--json').out) as { id: number };
    const planned = cli({ AKOSO_MOCK: '1' }, 'plan', String(goal.id), '-p', 'demo', '--json');
    expect(planned.code).toBe(0);
    const planApprovalId = (JSON.parse(planned.out) as { approvalId: number }).approvalId;

    const list = cli({}, 'approvals', '--json');
    expect(list.code).toBe(0);
    const rows = JSON.parse(list.out) as ApprovalRow[];
    expect(rows).toEqual([
        expect.objectContaining({
            id: planApprovalId,
            kind: 'plan',
            status: 'pending',
            subject: `goal:${goal.id}`,
            requestedBy: 'cli',
        }),
    ]);
    const human = cli({}, 'approvals');
    expect(human.code).toBe(0);
    expect(human.out).toContain('plan');
    expect(human.out).toContain(`goal:${goal.id}`);

    const secondGoal = JSON.parse(cli({}, 'goal', 'new', 'Second', '-p', 'demo', '--json').out) as { id: number };
    const second = JSON.parse(cli({ AKOSO_MOCK: '1' }, 'plan', String(secondGoal.id), '-p', 'demo', '--json').out) as {
        approvalId: number;
    };
    const missingNote = cli({}, 'revise', String(second.approvalId));
    expect(missingNote.code).toBe(2);
    expect(missingNote.err).toContain('--note');
    const revised = cli({}, 'revise', String(second.approvalId), '--note', 'split the build task', '--json');
    expect(revised.code).toBe(0);
    const revisedResult = JSON.parse(revised.out) as DecisionResult;
    expect(revisedResult.approval).toMatchObject({
        status: 'revision',
        decidedBy: 'cli',
        note: 'split the build task',
    });
    expect(revisedResult.effects.issues ?? []).toEqual([]);
    const draftsStill = withDb((db) =>
        newIssueServiceFromDb({ DB: db }).list({ project: 'demo', goalId: secondGoal.id })
    );
    expect(draftsStill).toHaveLength(3);
    expect(draftsStill.every((issue) => issue.status === 'backlog' && issue.labels.includes('draft'))).toBe(true);
    const decidedAgain = cli({}, 'approve', String(second.approvalId));
    expect(decidedAgain.code).toBe(1);
    expect(decidedAgain.err).toContain('already revision');

    const approved = cli({}, 'approve', String(planApprovalId), '--note', 'looks good', '--json');
    expect(approved.code).toBe(0);
    const approvedResult = JSON.parse(approved.out) as DecisionResult;
    expect(approvedResult.approval).toMatchObject({
        status: 'approved',
        decidedBy: 'cli',
        note: 'looks good',
    });
    expect(approvedResult.effects.issues).toHaveLength(3);
    const moved = withDb((db) => newIssueServiceFromDb({ DB: db }).list({ project: 'demo', goalId: goal.id }));
    expect(moved.every((issue) => issue.status === 'todo' && !issue.labels.includes('draft'))).toBe(true);
    expect(cli({}, 'approvals').out).toContain('No pending approvals');
    const all = cli({}, 'approvals', '--all', '--json');
    expect((JSON.parse(all.out) as ApprovalRow[]).length).toBeGreaterThanOrEqual(2);

    // Rejecting a pending plan keeps its drafts.
    const thirdGoal = JSON.parse(cli({}, 'goal', 'new', 'Third', '-p', 'demo', '--json').out) as { id: number };
    const third = JSON.parse(cli({ AKOSO_MOCK: '1' }, 'plan', String(thirdGoal.id), '-p', 'demo', '--json').out) as {
        approvalId: number;
    };
    const rejected = cli({}, 'reject', String(third.approvalId), '--note', 'not now', '--json');
    expect(rejected.code).toBe(0);
    expect((JSON.parse(rejected.out) as DecisionResult).approval).toMatchObject({
        status: 'rejected',
        note: 'not now',
    });
    const thirdDrafts = withDb((db) =>
        newIssueServiceFromDb({ DB: db }).list({ project: 'demo', goalId: thirdGoal.id })
    );
    expect(thirdDrafts.every((issue) => issue.status === 'backlog')).toBe(true);

    const unknown = cli({}, 'approve', '99999');
    expect(unknown.code).toBe(1);
    expect(unknown.err).toContain('no approval 99999');
    expect(cli({}, 'approvals', '--help').code).toBe(0);
});

test('approvals CLI creates approved agents, applies budget overrides and rejects/merges merge requests', () => {
    const repo = makeProject('work');
    const agentApprovalId = withDb((db) => {
        const approvals = newApprovalService({ approvals: newApprovalRepository({ DB: db }) });
        return approvals.create({
            project: 'work',
            kind: 'agent',
            subject: 'agent:security-reviewer',
            requestedBy: 'cli',
            payload: {
                project: 'work',
                name: 'security-reviewer',
                role: 'verifier',
                runner: 'mock',
                model: 'sec-model',
                skills: ['security'],
                manager: 'lead',
                timeout_min: 20,
                heartbeat_min: 10,
                wake_on: ['approved'],
                instructions: 'Review security issues.',
                requesterAgent: 'lead',
                summary: 'Create security reviewer',
            },
        }).id;
    });
    const agentApproved = cli({}, 'approve', String(agentApprovalId), '--json');
    expect(agentApproved.code).toBe(0);
    expect((JSON.parse(agentApproved.out) as DecisionResult).effects.file).toBe('.akoso/agents/security-reviewer.md');
    expect(existsSync(join(repo, '.akoso', 'agents', 'security-reviewer.md'))).toBe(true);
    const shownAgent = cli({}, 'agents', 'show', 'security-reviewer', '-p', 'work', '--json');
    expect(shownAgent.code).toBe(0);
    expect(JSON.parse(shownAgent.out)).toMatchObject({
        name: 'security-reviewer',
        role: 'verifier',
        runner: 'mock',
        model: 'sec-model',
        heartbeatMin: 10,
        wakeTriggers: ['approved'],
    });
    Bun.spawnSync(['git', '-C', repo, 'add', '-A']);
    Bun.spawnSync(['git', '-C', repo, 'commit', '-q', '-m', 'add security reviewer']);

    // Budget override: reject leaves it exceeded, approve unblocks.
    expect(cli({}, 'budget', 'set', 'project', 'work', '5').code).toBe(0);
    const month = new Date().toISOString().slice(0, 7);
    const override1 = withDb((db) => {
        newCostRepository({ DB: db }).insertHistory({
            ts: `${month}-05T10:00:00+00:00`,
            project: 'work',
            task: 'T-1',
            agent: 'builder',
            runner: 'mock',
            model: 'm',
            costUsd: 6,
        });
        const budgets = newBudgetServiceFromDb({ DB: db });
        const budget = budgets.getByScopeTarget('project', 'work');
        if (!budget) throw new Error('expected project budget');
        return budgets.requestOverride(budget.id, 'cli').id;
    });
    expect(cli({}, 'reject', String(override1), '--note', 'too costly', '--json').code).toBe(0);
    expect(JSON.parse(cli({}, 'budget', 'list', '--json').out)).toEqual([
        expect.objectContaining({ scope: 'project', target: 'work', state: 'exceeded', overridden: false }),
    ]);
    const override2 = withDb((db) => {
        const budgets = newBudgetServiceFromDb({ DB: db });
        const budget = budgets.getByScopeTarget('project', 'work');
        if (!budget) throw new Error('expected project budget');
        return budgets.requestOverride(budget.id, 'cli').id;
    });
    expect(override2).not.toBe(override1);
    expect(cli({}, 'approve', String(override2), '--json').code).toBe(0);
    expect(JSON.parse(cli({}, 'budget', 'list', '--json').out)).toEqual([
        expect.objectContaining({
            scope: 'project',
            target: 'work',
            state: 'overridden',
            overridden: true,
            approvalId: override2,
        }),
    ]);

    // Merge approvals with --no-merge: approve merges, reject leaves the branch unmerged.
    expect(cli({}, 'issue', 'new', 'First task', '-p', 'work', '--assignee', 'builder').code).toBe(0);
    const run1 = cli({ AKOSO_MOCK: '1' }, 'run', 'T-1', '-p', 'work', '--mock', '--no-merge');
    expect(run1.code).toBe(0);
    expect(run1.out).toContain('passed');
    const mergeList = cli({}, 'approvals', '--json', '--kind', 'merge');
    const mergeApproval1 = (JSON.parse(mergeList.out) as ApprovalRow[])[0] as ApprovalRow;
    expect(mergeApproval1).toMatchObject({ kind: 'merge', status: 'pending', subject: 'issue:T-1' });
    const merged = cli({}, 'approve', String(mergeApproval1.id), '--json');
    expect(merged.code).toBe(0);
    expect((JSON.parse(merged.out) as DecisionResult).effects.run?.state).toBe('merged');
    const runState1 = withDb((db) => newIssueServiceFromDb({ DB: db }).require('work', 'T-1'));
    expect(runState1.status).toBe('done');

    expect(cli({}, 'issue', 'new', 'Second task', '-p', 'work', '--assignee', 'builder').code).toBe(0);
    const run2 = cli({ AKOSO_MOCK: '1' }, 'run', 'T-2', '-p', 'work', '--mock', '--no-merge');
    expect(run2.code).toBe(0);
    const mergeApproval2 = (JSON.parse(cli({}, 'approvals', '--json', '--kind', 'merge').out) as ApprovalRow[]).find(
        (row) => row.subject === 'issue:T-2'
    ) as ApprovalRow;
    const rejected = cli({}, 'reject', String(mergeApproval2.id), '--note', 'wait for review', '--json');
    expect(rejected.code).toBe(0);
    expect((JSON.parse(rejected.out) as DecisionResult).effects.run?.state).toBe('needs-human');
    const secondIssue = withDb((db) => newIssueServiceFromDb({ DB: db }).require('work', 'T-2'));
    expect(secondIssue.status).toBe('blocked');
    expect(secondIssue.blockedReason).toContain('wait for review');
    expect(cli({}, 'approvals', '--json').out).not.toContain(`"id":${mergeApproval2.id},"project"`);
});
