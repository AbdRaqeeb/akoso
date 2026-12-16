import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nowIso, runSync } from '@akoso/shared';
import { newTestServer, TEST_ADMIN } from '../utils/server';

let server: Awaited<ReturnType<typeof newTestServer>>;
let adminCookieValue = '';
let month = '';

function sh(cwd: string, ...args: string[]) {
    const result = runSync(['git', '-C', cwd, ...args]);
    if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
}

function addProject(name: string): void {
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
            checks: [],
            pre_merge: [],
            check_timeout_min: 1,
        },
        limits: { fix_rounds: 0, auto_merge: false, requeue_attempts: 0 },
        isolation: { env_script: '' },
        push: { enabled: false, remote: 'origin', branch: '', no_verify: true },
    };
    writeFileSync(join(repo, '.akoso', 'config.json'), `${JSON.stringify(config, null, 4)}\n`);
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-q', '-m', 'init');
    const now = nowIso();
    server.db.run('INSERT INTO projects (name, path, created_at, updated_at) VALUES (?, ?, ?, ?)', [
        name,
        repo,
        now,
        now,
    ]);
}

async function admin() {
    if (!adminCookieValue) adminCookieValue = await server.login(TEST_ADMIN.email, TEST_ADMIN.password);
    return as(adminCookieValue);
}

function as(cookie: string) {
    return {
        call: (method: string, path: string, json?: unknown) =>
            server.call(method, path, json, { headers: { cookie } }),
    };
}

function seedCost(input: { project: string; agent?: string; costUsd: number; day?: string }): void {
    server.repo.cost.insertHistory({
        ts: `${month}-${input.day ?? '05'}T10:00:00+00:00`,
        project: input.project,
        task: 'T-1',
        agent: input.agent ?? 'builder',
        runner: 'mock',
        model: 'm1',
        inputTokens: 100,
        outputTokens: 10,
        cacheTokens: 0,
        costUsd: input.costUsd,
    });
}

beforeEach(async () => {
    adminCookieValue = '';
    month = new Date().toISOString().slice(0, 7);
    server = await newTestServer();
    addProject('alpha');
    addProject('beta');
});
afterEach(() => {
    server.close();
    rmSync(server.dir, { recursive: true, force: true });
});

describe('budgets API', () => {
    test('CRUD, upsert and validation for project, agent and portfolio budgets', async () => {
        const adminCall = await admin();
        const created = await adminCall.call('POST', '/api/budgets', {
            scope: 'project',
            target: 'alpha',
            monthlyCapUsd: 10,
        });
        expect(created.status).toBe(201);
        expect(created.body.data).toMatchObject({
            scope: 'project',
            target: 'alpha',
            monthlyCapUsd: 10,
            enabled: true,
            period: month,
            spendUsd: 0,
            capUsd: 10,
            percent: 0,
            state: 'ok',
            overridden: false,
        });
        const projectId = created.body.data.id as number;

        // Upserting the same scope+target updates the cap and keeps one row.
        const upserted = await adminCall.call('POST', '/api/budgets', {
            scope: 'project',
            target: 'alpha',
            monthlyCapUsd: 12.5,
        });
        expect(upserted.status).toBe(200);
        expect(upserted.body.data).toMatchObject({ id: projectId, monthlyCapUsd: 12.5 });

        const agentBudget = await adminCall.call('POST', '/api/budgets', {
            scope: 'agent',
            target: 'scout',
            monthlyCapUsd: 5,
        });
        expect(agentBudget.status).toBe(201);
        const portfolioBudget = await adminCall.call('POST', '/api/budgets', {
            scope: 'portfolio',
            target: 'default',
            monthlyCapUsd: 50,
        });
        expect(portfolioBudget.status).toBe(201);

        const patched = await adminCall.call('PATCH', `/api/budgets/${projectId}`, {
            monthlyCapUsd: 20,
            enabled: false,
        });
        expect(patched.status).toBe(200);
        expect(patched.body.data).toMatchObject({ id: projectId, monthlyCapUsd: 20, enabled: false });

        const listed = await adminCall.call('GET', '/api/budgets');
        expect(listed.status).toBe(200);
        expect(
            listed.body.data.map((item: { scope: string; target: string }) => `${item.scope}:${item.target}`).sort()
        ).toEqual(['agent:scout', 'portfolio:default', 'project:alpha']);
        const filtered = await adminCall.call('GET', '/api/budgets?project=alpha');
        expect(filtered.status).toBe(200);
        expect(filtered.body.data.map((item: { id: number }) => item.id)).toEqual([projectId]);

        const removed = await adminCall.call('DELETE', `/api/budgets/${portfolioBudget.body.data.id}`);
        expect(removed.status).toBe(200);
        expect(removed.body.data).toEqual({ removed: true });
        expect((await adminCall.call('DELETE', `/api/budgets/${portfolioBudget.body.data.id}`)).status).toBe(404);

        // Validation.
        for (const body of [
            { scope: 'project', target: 'alpha', monthlyCapUsd: 0 },
            { scope: 'project', target: ' ', monthlyCapUsd: 5 },
            { scope: 'nope', target: 'alpha', monthlyCapUsd: 5 },
            { scope: 'project', target: 'alpha' },
        ]) {
            expect((await adminCall.call('POST', '/api/budgets', body)).status).toBe(400);
        }
        expect((await adminCall.call('PATCH', `/api/budgets/${projectId}`, {})).status).toBe(400);
        expect((await adminCall.call('PATCH', '/api/budgets/9999', { monthlyCapUsd: 5 })).status).toBe(404);
        expect(
            (await adminCall.call('POST', '/api/budgets', { scope: 'project', target: 'ghost', monthlyCapUsd: 5 }))
                .status
        ).toBe(404);
    });

    test('access: owners manage project budgets, agent/portfolio budgets are admin-only, hidden projects 404', async () => {
        const adminCall = await admin();
        const owner = await server.createUser({
            name: 'Olive',
            email: 'olive-budget@example.com',
            project: { name: 'alpha', role: 'owner' },
        });
        const viewer = await server.createUser({
            name: 'Vera',
            email: 'vera-budget@example.com',
            project: { name: 'alpha', role: 'viewer' },
        });
        const outsider = await server.createUser({ name: 'Otis', email: 'otis-budget@example.com' });
        const asOwner = as(owner.cookie);
        const asViewer = as(viewer.cookie);
        const asOutsider = as(outsider.cookie);

        const ownerCreated = await asOwner.call('POST', '/api/budgets', {
            scope: 'project',
            target: 'alpha',
            monthlyCapUsd: 10,
        });
        expect(ownerCreated.status).toBe(201);
        const ownerId = ownerCreated.body.data.id as number;
        expect((await asOwner.call('PATCH', `/api/budgets/${ownerId}`, { monthlyCapUsd: 15 })).status).toBe(200);

        // A viewer cannot create or change budgets, but can see the project's budget.
        expect(
            (await asViewer.call('POST', '/api/budgets', { scope: 'project', target: 'alpha', monthlyCapUsd: 5 }))
                .status
        ).toBe(403);
        expect((await asViewer.call('PATCH', `/api/budgets/${ownerId}`, { monthlyCapUsd: 5 })).status).toBe(403);
        expect((await asViewer.call('DELETE', `/api/budgets/${ownerId}`)).status).toBe(403);
        const viewerList = await asViewer.call('GET', '/api/budgets');
        expect(viewerList.status).toBe(200);
        expect(viewerList.body.data.map((item: { id: number }) => item.id)).toEqual([ownerId]);

        // Project budget management on another (hidden) project is 404; agent/portfolio need an admin.
        expect(
            (await asOwner.call('POST', '/api/budgets', { scope: 'project', target: 'beta', monthlyCapUsd: 5 })).status
        ).toBe(404);
        expect((await asOwner.call('GET', '/api/budgets?project=beta')).status).toBe(404);
        expect(
            (await asOwner.call('POST', '/api/budgets', { scope: 'agent', target: 'scout', monthlyCapUsd: 5 })).status
        ).toBe(403);
        expect(
            (await asOwner.call('POST', '/api/budgets', { scope: 'portfolio', target: 'default', monthlyCapUsd: 5 }))
                .status
        ).toBe(403);

        await adminCall.call('POST', '/api/budgets', { scope: 'agent', target: 'scout', monthlyCapUsd: 5 });
        await adminCall.call('POST', '/api/budgets', { scope: 'portfolio', target: 'default', monthlyCapUsd: 50 });
        // Non-admins do not see agent/portfolio budgets.
        expect(
            (await asOwner.call('GET', '/api/budgets')).body.data.map((item: { scope: string }) => item.scope)
        ).toEqual(['project']);
        const outsiderList = await asOutsider.call('GET', '/api/budgets');
        expect(outsiderList.status).toBe(200);
        expect(outsiderList.body.data).toEqual([]);
        expect((await asOutsider.call('GET', '/api/budgets?project=alpha')).status).toBe(404);
        const ownerPitched = await adminCall.call('POST', '/api/budgets', {
            scope: 'project',
            target: 'beta',
            monthlyCapUsd: 5,
        });
        expect((await asOwner.call('GET', `/api/budgets`)).body.data.map((item: { id: number }) => item.id)).toEqual([
            ownerId,
        ]);
        expect((await asOwner.call('DELETE', `/api/budgets/${ownerPitched.body.data.id}`)).status).toBe(404);
        expect(
            (await asOwner.call('PATCH', `/api/budgets/${ownerPitched.body.data.id}`, { monthlyCapUsd: 9 })).status
        ).toBe(404);
    });

    test('80% warning activity/event once per period, budget problem, raise cap and override approval', async () => {
        const adminCall = await admin();
        const owner = await server.createUser({
            name: 'Olive',
            email: 'olive-budget2@example.com',
            project: { name: 'alpha', role: 'owner' },
        });
        const viewer = await server.createUser({
            name: 'Vera',
            email: 'vera-budget2@example.com',
            project: { name: 'alpha', role: 'viewer' },
        });
        const asOwner = as(owner.cookie);
        const asViewer = as(viewer.cookie);
        const events: { type: string; [key: string]: unknown }[] = [];
        server.application.bus.on('budget.warning', (event) => {
            events.push(event as unknown as { type: string; [key: string]: unknown });
        });
        server.application.bus.on('budget.exceeded', (event) => {
            events.push(event as unknown as { type: string; [key: string]: unknown });
        });

        const created = await adminCall.call('POST', '/api/budgets', {
            scope: 'project',
            target: 'alpha',
            monthlyCapUsd: 10,
        });
        const budgetId = created.body.data.id as number;
        seedCost({ project: 'alpha', costUsd: 8.5 });
        const evaluated = server.application.services.budget.evaluate();
        expect(evaluated.warnings).toHaveLength(1);
        expect(events.map((event) => event.type)).toEqual(['budget.warning']);
        expect(events[0]).toMatchObject({
            budgetId,
            scope: 'project',
            target: 'alpha',
            project: 'alpha',
            period: month,
        });

        const activity = server.repo.activity
            .list({ project: 'alpha', limit: 20 })
            .filter((item) => item.kind === 'budget.warning');
        expect(activity).toHaveLength(1);
        expect(activity[0]).toMatchObject({ kind: 'budget.warning', project: 'alpha' });
        // A second evaluate in the same month is a no-op.
        expect(server.application.services.budget.evaluate().warnings).toHaveLength(0);
        expect(
            server.repo.activity.list({ project: 'alpha', limit: 20 }).filter((item) => item.kind === 'budget.warning')
        ).toHaveLength(1);

        // Inbox warning at 80% with a raise-cap action, visible to project viewers.
        const warningList = await asViewer.call('GET', '/api/problems?project=alpha');
        const warningProblem = warningList.body.data.find(
            (problem: { id: string }) => problem.id === 'alpha:__budget__'
        );
        expect(warningProblem).toMatchObject({
            kind: 'budget',
            state: 'warning',
            actions: ['raise-cap'],
            primary: 'raise-cap',
            budget: { budgetId, scope: 'project', target: 'alpha', period: month, state: 'warning' },
        });
        const myProblems = await asViewer.call('GET', '/api/problems');
        expect(myProblems.body.data.some((problem: { id: string }) => problem.id === 'alpha:__budget__')).toBe(true);

        // Raising the cap needs project settings; viewers are denied, owners succeed.
        expect(
            (await asViewer.call('POST', '/api/problems/alpha:__budget__/action', { action: 'raise-cap' })).status
        ).toBe(403);
        expect(
            (await asOwner.call('POST', '/api/problems/alpha:__budget__/action', { action: 'raise-cap' })).status
        ).toBe(400);
        const raised = await asOwner.call('POST', '/api/problems/alpha:__budget__/action', {
            action: 'raise-cap',
            amount: 20,
        });
        expect(raised.status).toBe(200);
        expect(raised.body.data).toMatchObject({
            ok: true,
            action: 'raise-cap',
            budget: { id: budgetId, monthlyCapUsd: 20 },
            status: { id: budgetId, state: 'ok', capUsd: 20, spendUsd: 8.5 },
        });
        expect(
            (await asViewer.call('GET', '/api/problems?project=alpha')).body.data.some(
                (problem: { id: string }) => problem.id === 'alpha:__budget__'
            )
        ).toBe(false);

        // Back at 100%: exceeded problem with both actions and a second activity/event.
        await adminCall.call('PATCH', `/api/budgets/${budgetId}`, { monthlyCapUsd: 10 });
        seedCost({ project: 'alpha', costUsd: 2 });
        const exceededEval = server.application.services.budget.evaluate();
        expect(exceededEval.exceeded).toHaveLength(1);
        expect(events.map((event) => event.type)).toEqual(['budget.warning', 'budget.exceeded']);
        expect(
            server.repo.activity.list({ project: 'alpha', limit: 20 }).filter((item) => item.kind === 'budget.exceeded')
        ).toHaveLength(1);

        const exceededList = await asViewer.call('GET', '/api/problems?project=alpha');
        const exceeded = exceededList.body.data.find((problem: { id: string }) => problem.id === 'alpha:__budget__');
        expect(exceeded).toMatchObject({
            kind: 'budget',
            state: 'exceeded',
            actions: ['raise-cap', 'override-once'],
            primary: 'raise-cap',
        });
        const detail = await asViewer.call('GET', '/api/problems/alpha:__budget__');
        expect(detail.status).toBe(200);
        expect(detail.body.data.labels).toMatchObject({ 'raise-cap': 'Raise cap', 'override-once': 'Override once' });
        expect(
            detail.body.data.sections.find((section: { label: string }) => section.label === 'Budget details')?.text
        ).toContain('spend: $10.50');

        // Override once creates a pending budget approval; it does not unblock until approved.
        expect(
            (await asViewer.call('POST', '/api/problems/alpha:__budget__/action', { action: 'override-once' })).status
        ).toBe(403);
        const requested = await asOwner.call('POST', '/api/problems/alpha:__budget__/action', {
            action: 'override-once',
        });
        expect(requested.status).toBe(200);
        expect(requested.body.data).toMatchObject({
            ok: true,
            action: 'override-once',
            approval: {
                kind: 'budget',
                status: 'pending',
                subject: 'budget:project:alpha',
                payload: { budgetId, budgetScope: 'project', budgetTarget: 'alpha', period: month },
            },
        });
        const approvalId = requested.body.data.approval.id as number;
        // Repeating the action reuses the pending approval.
        const repeated = await asOwner.call('POST', '/api/problems/alpha:__budget__/action', {
            action: 'override-once',
        });
        expect(repeated.body.data.approval.id).toBe(approvalId);
        expect(
            (await asViewer.call('GET', '/api/problems?project=alpha')).body.data.some(
                (problem: { id: string }) => problem.id === 'alpha:__budget__'
            )
        ).toBe(true);

        // Direct override endpoint also creates (or reuses) a pending approval.
        const direct = await asOwner.call('POST', `/api/budgets/${budgetId}/override`);
        expect(direct.status).toBe(200);
        expect(direct.body.data).toMatchObject({ kind: 'budget', status: 'pending', id: approvalId });

        // Approving the override (T22 approval service) clears the problem and marks the status overridden.
        server.application.services.approvals.decide(approvalId, { status: 'approved', decidedBy: 'ada' });
        expect(
            (await asViewer.call('GET', '/api/problems?project=alpha')).body.data.some(
                (problem: { id: string }) => problem.id === 'alpha:__budget__'
            )
        ).toBe(false);
        const afterApprove = await adminCall.call('GET', '/api/budgets?project=alpha');
        expect(afterApprove.body.data[0]).toMatchObject({
            id: budgetId,
            state: 'overridden',
            overridden: true,
            approvalId,
            spendUsd: 10.5,
        });
    });

    test('agent and portfolio budget problems are admin-only on the problems API and actions check admin access', async () => {
        const adminCall = await admin();
        const owner = await server.createUser({
            name: 'Olive',
            email: 'olive-budget3@example.com',
            project: { name: 'alpha', role: 'owner' },
        });
        const asOwner = as(owner.cookie);
        seedCost({ project: 'alpha', agent: 'scout', costUsd: 6 });
        server.repo.issue.create({ project: 'alpha', key: 'T-1', title: 'Scout task', assignee: 'scout' });
        const agentBudget = await adminCall.call('POST', '/api/budgets', {
            scope: 'agent',
            target: 'scout',
            monthlyCapUsd: 5,
        });
        const portfolioBudget = await adminCall.call('POST', '/api/budgets', {
            scope: 'portfolio',
            target: 'default',
            monthlyCapUsd: 5,
        });
        seedCost({ project: 'alpha', agent: 'scout', costUsd: 6, day: '06' });
        expect(agentBudget.status).toBe(201);
        expect(portfolioBudget.status).toBe(201);

        const mine = await asOwner.call('GET', '/api/problems?project=alpha');
        const ownerBudgetIds = mine.body.data
            .filter((problem: { kind: string }) => problem.kind === 'budget')
            .map((problem: { id: string }) => problem.id);
        expect(ownerBudgetIds).toEqual([]);
        expect((await asOwner.call('GET', '/api/problems/alpha:__budget_agent__:scout')).status).toBe(404);
        expect((await asOwner.call('GET', '/api/problems/alpha:__budget_portfolio__')).status).toBe(404);
        expect(
            (
                await asOwner.call('POST', '/api/problems/alpha:__budget_portfolio__/action', {
                    action: 'raise-cap',
                    amount: 50,
                })
            ).status
        ).toBe(403);

        const adminProblems = await adminCall.call('GET', '/api/problems?project=alpha');
        const adminBudgetIds = adminProblems.body.data
            .filter((problem: { kind: string }) => problem.kind === 'budget')
            .map((problem: { id: string }) => problem.id)
            .sort();
        expect(adminBudgetIds).toEqual(['alpha:__budget_agent__:scout', 'alpha:__budget_portfolio__']);
        const detail = await adminCall.call('GET', '/api/problems/alpha:__budget_agent__:scout');
        expect(detail.status).toBe(200);
        expect(detail.body.data).toMatchObject({
            kind: 'budget',
            state: 'exceeded',
            budget: { scope: 'agent', target: 'scout' },
        });
        const raised = await adminCall.call('POST', '/api/problems/alpha:__budget_agent__:scout/action', {
            action: 'raise-cap',
            monthlyCapUsd: 20,
        });
        expect(raised.status).toBe(200);
        expect(raised.body.data.budget).toMatchObject({ id: agentBudget.body.data.id, monthlyCapUsd: 20 });
    });
});
