import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { nowIso } from '@akoso/shared';
import { newTestServer, TEST_ADMIN } from '../utils/server';

let server: Awaited<ReturnType<typeof newTestServer>>;
let adminCookie = '';

function addProject(name: string): void {
    const now = nowIso();
    server.db.run('INSERT INTO projects (name, path, created_at, updated_at) VALUES (?, ?, ?, ?)', [
        name,
        `${server.dir}/${name}`,
        now,
        now,
    ]);
}

async function admin() {
    if (!adminCookie) adminCookie = await server.login(TEST_ADMIN.email, TEST_ADMIN.password);
    return as(adminCookie);
}

function as(cookie: string) {
    return {
        call: (method: string, path: string, json?: unknown) =>
            server.call(method, path, json, { headers: { cookie } }),
    };
}

function seedCost(project: string, costUsd: number): void {
    const month = new Date().toISOString().slice(0, 7);
    server.repo.cost.insertHistory({
        ts: `${month}-05T10:00:00+00:00`,
        project,
        task: 'T-1',
        agent: 'builder',
        runner: 'mock',
        model: 'm1',
        inputTokens: 10,
        outputTokens: 5,
        cacheTokens: 0,
        costUsd,
    });
}

function upsertAgent(project: string, name: string, role: string, manager: string | null): void {
    server.repo.agents.upsert(project, {
        name,
        role,
        runner: 'mock',
        model: 'm1',
        skills: [],
        manager,
        timeoutMin: 10,
        heartbeatMin: 0,
        wakeTriggers: [],
        instructions: '',
        source: 'file',
    });
}

beforeEach(async () => {
    adminCookie = '';
    server = await newTestServer();
    addProject('alpha');
    addProject('beta');
    addProject('gamma');
});
afterEach(() => {
    server.close();
    rmSync(server.dir, { recursive: true, force: true });
});

describe('portfolios API', () => {
    test('CRUD, mission goals, project assignment, visibility and admin-only mutations', async () => {
        const adminCall = await admin();
        const owner = await server.createUser({
            name: 'Olive',
            email: 'olive-portfolio@example.com',
            project: { name: 'alpha', role: 'owner' },
        });
        const outsider = await server.createUser({ name: 'Otto', email: 'otto-portfolio@example.com' });
        const asOwner = as(owner.cookie);
        const asOutsider = as(outsider.cookie);

        const initial = await adminCall.call('GET', '/api/portfolios');
        expect(initial.status).toBe(200);
        expect(initial.body.data.map((item: { id: string }) => item.id)).toEqual(['default']);
        expect(initial.body.data[0]).toMatchObject({ id: 'default', projects: ['alpha', 'beta', 'gamma'] });

        const ownerInitial = await asOwner.call('GET', '/api/portfolios');
        expect(ownerInitial.body.data.map((item: { id: string }) => item.id)).toEqual(['default']);
        expect(ownerInitial.body.data[0].projects).toEqual(['alpha']);
        expect((await asOutsider.call('GET', '/api/portfolios')).body.data).toEqual([]);

        const created = await adminCall.call('POST', '/api/portfolios', {
            name: 'Mobile',
            description: 'Phone apps',
            missionTitle: 'Mobile mission',
            missionBody: 'Offline first',
        });
        expect(created.status).toBe(201);
        expect(created.body.data).toMatchObject({ id: 'mobile', name: 'Mobile', description: 'Phone apps' });
        expect((await adminCall.call('POST', '/api/portfolios', { name: 'mobile' })).status).toBe(409);
        expect((await adminCall.call('POST', '/api/portfolios', { name: ' ' })).status).toBe(400);
        expect((await asOwner.call('POST', '/api/portfolios', { name: 'Nope' })).status).toBe(403);

        const defaultMission = await adminCall.call('POST', '/api/goals', { title: 'Default mission' });
        expect(defaultMission.status).toBe(201);
        expect(defaultMission.body.data.portfolioId).toBe('default');
        const goals = await adminCall.call('GET', '/api/goals');
        const roots = goals.body.data as { id: number; title: string; portfolioId: string | null }[];
        const mobileMission = roots.find((root) => root.portfolioId === 'mobile');
        expect(mobileMission).toMatchObject({ title: 'Mobile mission', project: null });
        expect(roots.some((root) => root.portfolioId === 'default')).toBe(true);

        const assigned = await adminCall.call('POST', '/api/portfolios/mobile/projects/alpha');
        expect(assigned.status).toBe(200);
        expect(assigned.body.data.projects.map((p: { name: string }) => p.name)).toEqual(['alpha']);
        expect((await adminCall.call('POST', '/api/portfolios/mobile/projects/ghost')).status).toBe(404);

        const projectGoal = await adminCall.call('POST', '/api/goals', { title: 'Alpha goal', project: 'alpha' });
        expect(projectGoal.status).toBe(201);
        expect(projectGoal.body.data.parentId).toBe(mobileMission?.id);
        const linked = await adminCall.call('POST', '/api/projects/alpha/issues', {
            title: 'Alpha mobile task',
            goalId: mobileMission?.id,
        });
        expect(linked.status).toBe(201);
        expect(linked.body.data.goalId).toBe(mobileMission?.id);
        expect(
            (
                await adminCall.call('POST', '/api/projects/alpha/issues', {
                    title: 'Wrong mission',
                    goalId: defaultMission.body.data.id,
                })
            ).status
        ).toBe(400);

        // Owner can read Mobile (alpha is visible) but not mutate; default has no visible projects.
        const ownerList = await asOwner.call('GET', '/api/portfolios');
        expect(ownerList.body.data.map((item: { id: string }) => item.id)).toEqual(['mobile']);
        const ownerDetail = await asOwner.call('GET', '/api/portfolios/mobile');
        expect(ownerDetail.status).toBe(200);
        expect(ownerDetail.body.data.projects.map((p: { name: string }) => p.name)).toEqual(['alpha']);
        expect((await asOwner.call('GET', '/api/portfolios/default')).status).toBe(404);
        expect((await asOwner.call('PATCH', '/api/portfolios/mobile', { name: 'Nope' })).status).toBe(403);
        expect((await asOwner.call('DELETE', '/api/portfolios/mobile')).status).toBe(403);
        expect((await asOwner.call('PUT', '/api/portfolios/mobile/projects', { projects: ['alpha'] })).status).toBe(
            403
        );
        expect((await asOutsider.call('GET', '/api/portfolios')).body.data).toEqual([]);
        expect((await asOutsider.call('GET', '/api/portfolios/mobile')).status).toBe(404);
        expect((await asOutsider.call('GET', '/api/portfolios/mobile/board')).status).toBe(404);

        const patched = await adminCall.call('PATCH', '/api/portfolios/mobile', {
            name: 'Phones',
            description: 'Updated',
            missionTitle: 'Phones mission',
        });
        expect(patched.status).toBe(200);
        expect(patched.body.data).toMatchObject({ name: 'Phones', description: 'Updated' });
        expect((await adminCall.call('PATCH', '/api/portfolios/mobile', {})).status).toBe(400);
        const goalsAfter = await adminCall.call('GET', '/api/goals');
        const phoneMission = (goalsAfter.body.data as { id: number; title: string; portfolioId: string | null }[]).find(
            (root) => root.portfolioId === 'mobile'
        );
        expect(phoneMission?.title).toBe('Phones mission');

        const replaced = await adminCall.call('PUT', '/api/portfolios/mobile/projects', {
            projects: ['alpha', 'beta'],
        });
        expect(replaced.status).toBe(200);
        expect(replaced.body.data.projects.map((p: { name: string }) => p.name)).toEqual(['alpha', 'beta']);
        expect((await adminCall.call('PUT', '/api/portfolios/mobile/projects', { projects: ['ghost'] })).status).toBe(
            404
        );
        expect((await adminCall.call('PUT', '/api/portfolios/mobile/projects', { projects: 'alpha' })).status).toBe(
            400
        );

        expect((await adminCall.call('DELETE', '/api/portfolios/mobile')).status).toBe(409);
        expect((await adminCall.call('DELETE', '/api/portfolios/default')).status).toBe(409);
        const cleared = await adminCall.call('PUT', '/api/portfolios/mobile/projects', { projects: [] });
        expect(cleared.status).toBe(200);
        expect(cleared.body.data.projects).toEqual([]);
        const removed = await adminCall.call('DELETE', '/api/portfolios/mobile');
        expect(removed.status).toBe(200);
        expect(removed.body.data).toEqual({ removed: true });
        expect((await adminCall.call('GET', '/api/portfolios/mobile')).status).toBe(404);
        const remainingGoals = await adminCall.call('GET', '/api/goals');
        expect(
            (remainingGoals.body.data as { portfolioId: string | null }[]).some((root) => root.portfolioId === 'mobile')
        ).toBe(false);

        const activity = server.repo.activity.list({ limit: 50 });
        expect(activity.some((item) => item.kind === 'portfolio.created' && item.actor)).toBe(true);
        expect(activity.some((item) => item.kind === 'portfolio.project_assigned')).toBe(true);
    });

    test('combined overview, board, org chart, budget and visible-project filtering', async () => {
        const adminCall = await admin();
        const owner = await server.createUser({
            name: 'Olive',
            email: 'olive-portfolio2@example.com',
            project: { name: 'alpha', role: 'owner' },
        });
        const asOwner = as(owner.cookie);

        const created = await adminCall.call('POST', '/api/portfolios', {
            name: 'Mobile',
            missionTitle: 'Mobile mission',
        });
        const mobileId = created.body.data.id as string;
        await adminCall.call('PUT', `/api/portfolios/${mobileId}/projects`, { projects: ['alpha', 'beta'] });
        const mission = (await adminCall.call('GET', '/api/goals')).body.data.find(
            (root: { portfolioId: string | null }) => root.portfolioId === mobileId
        );
        const alphaGoal = await adminCall.call('POST', '/api/goals', { title: 'Alpha goal', project: 'alpha' });
        const goalId = alphaGoal.body.data.id as number;

        const i1 = await adminCall.call('POST', '/api/projects/alpha/issues', {
            title: 'Alpha active',
            assignee: 'builder',
            goalId,
        });
        await adminCall.call('PATCH', `/api/projects/alpha/issues/${i1.body.data.key}`, { status: 'in_progress' });
        await adminCall.call('POST', '/api/projects/alpha/issues', { title: 'Alpha done' });
        const i1Done = await adminCall.call('POST', '/api/projects/alpha/issues', { title: 'Alpha finished' });
        await adminCall.call('PATCH', `/api/projects/alpha/issues/${i1Done.body.data.key}`, { status: 'done' });
        const betaIssue = await adminCall.call('POST', '/api/projects/beta/issues', {
            title: 'Beta blocked',
            assignee: 'reviewer',
        });
        const betaKey = betaIssue.body.data.key as string;
        await adminCall.call('PATCH', `/api/projects/beta/issues/${betaKey}`, { status: 'blocked' });
        await adminCall.call('POST', '/api/projects/gamma/issues', { title: 'Gamma hidden' });

        upsertAgent('alpha', 'builder', 'builder', null);
        upsertAgent('beta', 'reviewer', 'verifier', 'builder');
        upsertAgent('gamma', 'ghost', 'builder', null);
        const activeRun = server.repo.run.create({
            project: 'alpha',
            task: i1.body.data.key,
            state: 'building',
            step: 'building',
        });
        server.repo.run.create({ project: 'beta', task: betaKey, state: 'merged', step: 'merged' });
        server.repo.activity.create({ project: 'beta', kind: 'note', message: 'Beta note' });

        seedCost('alpha', 6);
        seedCost('beta', 2);
        seedCost('gamma', 20);
        const budget = await adminCall.call('POST', '/api/budgets', {
            scope: 'portfolio',
            target: 'Mobile',
            monthlyCapUsd: 10,
        });
        expect(budget.status).toBe(201);
        expect(budget.body.data).toMatchObject({ scope: 'portfolio', target: mobileId, spendUsd: 8, capUsd: 10 });
        expect(budget.body.data.state).toBe('warning');
        expect(
            (
                await asOwner.call('POST', '/api/budgets', {
                    scope: 'portfolio',
                    target: mobileId,
                    monthlyCapUsd: 5,
                })
            ).status
        ).toBe(403);

        const detail = await adminCall.call('GET', `/api/portfolios/${mobileId}`);
        expect(detail.status).toBe(200);
        const data = detail.body.data;
        expect(data.projects.map((p: { name: string }) => p.name)).toEqual(['alpha', 'beta']);
        expect(data.missionGoal?.id).toBe(mission.id);
        expect(data.goalTree[0]?.progress).toMatchObject({ done: 0, total: 1 });
        expect(data.counts).toMatchObject({ total: 4, open: 3, blocked: 1, done: 1, inProgress: 1 });
        expect(data.budgetStatus).toMatchObject({ target: mobileId, spendUsd: 8, capUsd: 10 });
        expect(
            data.orgChart.map((agent: { project: string; name: string }) => `${agent.project}/${agent.name}`)
        ).toEqual(['alpha/builder', 'beta/reviewer']);
        expect(data.orgChart.find((agent: { name: string }) => agent.name === 'builder')).toMatchObject({
            currentTask: i1.body.data.key,
            running: true,
            assignedOpenIssues: 1,
        });
        expect(data.orgChart.find((agent: { name: string }) => agent.name === 'reviewer')).toMatchObject({
            manager: 'builder',
            assignedOpenIssues: 1,
        });
        expect(data.activeRuns.map((run: { id: number }) => run.id)).toEqual([activeRun.id]);
        expect(data.recentRuns).toHaveLength(1);
        expect(data.activity.some((item: { message: string }) => item.message === 'Beta note')).toBe(true);
        expect(data.costs.spendUsd).toBe(8);
        expect(Array.isArray(data.problems)).toBe(true);

        const board = await adminCall.call('GET', `/api/portfolios/${mobileId}/board`);
        expect(board.status).toBe(200);
        expect(board.body.data.projects).toEqual(['alpha', 'beta']);
        expect(board.body.data.issues).toHaveLength(4);
        expect(board.body.data.issues.every((issue: { project: string }) => issue.project !== 'gamma')).toBe(true);
        const filtered = await adminCall.call('GET', `/api/portfolios/${mobileId}/board?project=alpha&status=done`);
        expect(filtered.body.data.issues.map((issue: { title: string }) => issue.title)).toEqual(['Alpha finished']);
        const limited = await adminCall.call('GET', `/api/portfolios/${mobileId}/board?limit=1`);
        expect(limited.body.data.issues).toHaveLength(1);
        expect((await adminCall.call('GET', `/api/portfolios/${mobileId}/board?project=gamma`)).status).toBe(404);
        expect((await adminCall.call('GET', `/api/portfolios/${mobileId}/board?status=bogus`)).status).toBe(400);
        expect((await adminCall.call('GET', `/api/portfolios/${mobileId}/board?limit=0`)).status).toBe(400);

        const issuesByPortfolio = await adminCall.call('GET', `/api/issues?portfolio=${mobileId}`);
        expect(issuesByPortfolio.status).toBe(200);
        expect(issuesByPortfolio.body.data).toHaveLength(4);
        expect(issuesByPortfolio.body.data.every((issue: { project: string }) => issue.project !== 'gamma')).toBe(true);
        expect((await adminCall.call('GET', `/api/issues?portfolio=${mobileId}&project=gamma`)).status).toBe(404);

        // The owner only sees alpha's slice of the mobile portfolio.
        const ownerDetail = await asOwner.call('GET', `/api/portfolios/${mobileId}`);
        expect(ownerDetail.status).toBe(200);
        expect(ownerDetail.body.data.projects.map((p: { name: string }) => p.name)).toEqual(['alpha']);
        expect(ownerDetail.body.data.counts.total).toBe(3);
        expect(ownerDetail.body.data.orgChart.map((agent: { name: string }) => agent.name)).toEqual(['builder']);
        expect(ownerDetail.body.data.budgetStatus.spendUsd).toBe(8);
        const ownerBoard = await asOwner.call('GET', `/api/portfolios/${mobileId}/board`);
        expect(ownerBoard.body.data.issues.every((issue: { project: string }) => issue.project === 'alpha')).toBe(true);
        expect((await asOwner.call('GET', `/api/portfolios/${mobileId}/board?project=beta`)).status).toBe(404);
        expect(
            (await asOwner.call('GET', `/api/budgets`)).body.data.every(
                (item: { scope: string }) => item.scope === 'project'
            )
        ).toBe(true);
    });
});
