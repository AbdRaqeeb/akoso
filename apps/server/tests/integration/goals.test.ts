import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { nowIso } from '@akoso/shared';
import { newTestServer, TEST_ADMIN } from '../utils/server';

let server: Awaited<ReturnType<typeof newTestServer>>;

function addProject(name: string): void {
    const now = nowIso();
    server.db.run('INSERT INTO projects (name, path, created_at, updated_at) VALUES (?, ?, ?, ?)', [
        name,
        server.dir,
        now,
        now,
    ]);
}

interface GoalData {
    id: number;
    project: string | null;
    parentId: number | null;
    title: string;
    body: string;
    status: string;
    ownerAgent: string | null;
    progress?: { done: number; total: number; percent: number };
    children?: GoalData[];
    chain?: GoalData[];
    issues?: { key: string; project: string; goalId: number | null }[];
}

function findGoal(nodes: GoalData[], id: number): GoalData | null {
    for (const node of nodes) {
        if (node.id === id) return node;
        const hit = findGoal(node.children ?? [], id);
        if (hit) return hit;
    }
    return null;
}

beforeEach(async () => {
    server = await newTestServer();
});
afterEach(() => {
    server.close();
    rmSync(server.dir, { recursive: true, force: true });
});

describe('goals API', () => {
    test('mission and project goals CRUD, tree progress, issue goalId and detail chain', async () => {
        addProject('alpha');
        addProject('beta');

        const mission = await server.call('POST', '/api/goals', { title: 'Mission', body: 'Top goal' });
        expect(mission.status).toBe(201);
        expect(mission.body.data).toMatchObject({ project: null, parentId: null, status: 'active', title: 'Mission' });
        expect((await server.call('POST', '/api/goals', { title: 'Second mission' })).status).toBe(409);
        expect((await server.call('POST', '/api/goals', { title: ' ' })).status).toBe(400);
        expect((await server.call('POST', '/api/goals', { title: 'No project', project: 'ghost' })).status).toBe(404);

        const goal = await server.call('POST', '/api/goals', {
            title: 'Auth',
            project: 'alpha',
            body: 'Users can sign in',
            ownerAgent: 'builder',
        });
        expect(goal.status).toBe(201);
        expect(goal.body.data).toMatchObject({
            project: 'alpha',
            parentId: mission.body.data.id,
            ownerAgent: 'builder',
        });
        const goalId = goal.body.data.id as number;
        const nested = await server.call('POST', '/api/goals', { title: 'Login', project: 'alpha', parentId: goalId });
        expect(nested.status).toBe(201);
        const nestedId = nested.body.data.id as number;
        expect(nested.body.data.parentId).toBe(goalId);
        expect(
            (await server.call('POST', '/api/goals', { title: 'Bad parent', project: 'alpha', parentId: 999 })).status
        ).toBe(400);
        const betaGoal = await server.call('POST', '/api/goals', { title: 'Beta goal', project: 'beta' });
        expect(betaGoal.body.data.parentId).toBe(mission.body.data.id);

        const i1 = await server.call('POST', '/api/projects/alpha/issues', { title: 'Wire login', goalId });
        expect(i1.status).toBe(201);
        expect(i1.body.data.goalId).toBe(goalId);
        const i2 = await server.call('POST', '/api/projects/alpha/issues', { title: 'Done nested', goalId: nestedId });
        const done = await server.call('PATCH', `/api/projects/alpha/issues/${i2.body.data.key}`, { status: 'done' });
        expect(done.body.data.goalId).toBe(nestedId);
        const i3 = await server.call('POST', '/api/projects/alpha/issues', { title: 'Dropped', goalId: nestedId });
        expect(i3.status).toBe(201);
        await server.call('PATCH', `/api/projects/alpha/issues/${i3.body.data.key}`, { status: 'cancelled' });
        const wrong = await server.call('POST', '/api/projects/alpha/issues', { title: 'Bad goal', goalId: 999 });
        expect(wrong.status).toBe(400);

        const list = await server.call('GET', '/api/goals');
        expect(list.status).toBe(200);
        const roots = list.body.data as GoalData[];
        expect(roots).toHaveLength(1);
        expect(roots[0]?.id).toBe(mission.body.data.id);
        expect(roots[0]?.children?.map((c) => c.id).sort()).toEqual([goalId, betaGoal.body.data.id].sort());
        expect(findGoal(roots, nestedId)?.progress).toEqual({ done: 1, total: 1, percent: 100 });
        expect(findGoal(roots, goalId)?.progress).toEqual({ done: 1, total: 2, percent: 50 });

        const shown = await server.call('GET', `/api/goals/${goalId}`);
        expect(shown.status).toBe(200);
        const detail = shown.body.data as GoalData;
        expect(detail.chain?.map((g) => g.id)).toEqual([mission.body.data.id, goalId]);
        expect(detail.progress).toEqual({ done: 1, total: 2, percent: 50 });
        expect(detail.issues?.map((i) => i.key)).toEqual([i1.body.data.key]);

        const patched = await server.call('PATCH', `/api/goals/${goalId}`, { status: 'paused', ownerAgent: null });
        expect(patched.status).toBe(200);
        expect(patched.body.data).toMatchObject({ status: 'paused', ownerAgent: null });
        expect((await server.call('PATCH', `/api/goals/${goalId}`, { status: 'bogus' })).status).toBe(400);
        expect((await server.call('PATCH', `/api/goals/${goalId}`, { parentId: nestedId })).status).toBe(400);
        expect((await server.call('GET', '/api/goals/999')).status).toBe(404);

        const relinked = await server.call('PATCH', `/api/projects/alpha/issues/${i1.body.data.key}`, {
            goalId: mission.body.data.id,
        });
        expect(relinked.status).toBe(200);
        expect(relinked.body.data.goalId).toBe(mission.body.data.id);
        expect(
            (await server.call('PATCH', `/api/projects/alpha/issues/${i1.body.data.key}`, { goalId: 999 })).status
        ).toBe(400);
        const unlinked = await server.call('PATCH', `/api/projects/alpha/issues/${i1.body.data.key}`, {
            goalId: null,
        });
        expect(unlinked.body.data.goalId).toBeNull();

        const removed = await server.call('DELETE', `/api/goals/${nestedId}`);
        expect(removed.status).toBe(200);
        expect((await server.call('GET', `/api/goals/${nestedId}`)).status).toBe(404);
        const afterDelete = await server.call('GET', `/api/projects/alpha/issues/${i2.body.data.key}`);
        expect(afterDelete.body.data.goalId).toBeNull();
    });

    test('visibility: mission is visible to every signed-in user, project goals require view, edits need edit_issue', async () => {
        addProject('alpha');
        addProject('beta');
        const admin = server.authAdmin.users().find((u) => u.email === TEST_ADMIN.email);
        const viewer = await server.createUser({
            name: 'Vera',
            email: 'vera@example.com',
            project: { name: 'alpha', role: 'viewer' },
        });
        const member = await server.createUser({
            name: 'Miles',
            email: 'miles@example.com',
            project: { name: 'alpha', role: 'member' },
        });
        const outsider = await server.createUser({ name: 'Otto', email: 'otto@example.com' });
        const adminCookie = await server.login(TEST_ADMIN.email, TEST_ADMIN.password);
        const as = (cookie: string) => ({
            call: (method: string, path: string, json?: unknown) =>
                server.call(method, path, json, { headers: { cookie } }),
        });
        const viewerCall = as(viewer.cookie);
        const memberCall = as(member.cookie);
        const outsiderCall = as(outsider.cookie);
        const adminCall = as(adminCookie);

        const mission = await adminCall.call('POST', '/api/goals', { title: 'Mission' });
        const missionId = mission.body.data.id as number;
        const alphaGoal = await adminCall.call('POST', '/api/goals', { title: 'Alpha goal', project: 'alpha' });
        const betaGoal = await adminCall.call('POST', '/api/goals', { title: 'Beta goal', project: 'beta' });
        const alphaGoalId = alphaGoal.body.data.id as number;
        const betaGoalId = betaGoal.body.data.id as number;

        const pIssue = await adminCall.call('POST', '/api/projects/alpha/issues', {
            title: 'Alpha done',
            goalId: alphaGoalId,
        });
        await adminCall.call('PATCH', `/api/projects/alpha/issues/${pIssue.body.data.key}`, { status: 'done' });
        await adminCall.call('POST', '/api/projects/beta/issues', { title: 'Beta todo', goalId: betaGoalId });
        await adminCall.call('POST', '/api/projects/beta/issues', { title: 'Beta mission', goalId: missionId });
        const alphaMissionIssue = await adminCall.call('POST', '/api/projects/alpha/issues', {
            title: 'Alpha mission',
            goalId: missionId,
        });
        expect(alphaMissionIssue.body.data.goalId).toBe(missionId);

        const viewerTree = (await viewerCall.call('GET', '/api/goals')).body.data as GoalData[];
        expect(viewerTree).toHaveLength(1);
        expect(viewerTree[0]?.id).toBe(missionId);
        expect(viewerTree[0]?.children?.map((c) => c.id)).toEqual([alphaGoalId]);
        expect(viewerTree[0]?.progress).toEqual({ done: 1, total: 2, percent: 50 });

        const adminTree = (await adminCall.call('GET', '/api/goals')).body.data as GoalData[];
        expect(adminTree[0]?.progress).toEqual({ done: 1, total: 4, percent: 25 });

        const outsiderTree = (await outsiderCall.call('GET', '/api/goals')).body.data as GoalData[];
        expect(outsiderTree).toHaveLength(1);
        expect(outsiderTree[0]?.children).toEqual([]);
        expect(outsiderTree[0]?.progress).toEqual({ done: 0, total: 0, percent: 0 });

        expect((await viewerCall.call('GET', `/api/goals/${alphaGoalId}`)).status).toBe(200);
        expect((await viewerCall.call('GET', `/api/goals/${betaGoalId}`)).status).toBe(404);
        expect((await outsiderCall.call('GET', `/api/goals/${alphaGoalId}`)).status).toBe(404);
        expect((await outsiderCall.call('GET', `/api/goals/${missionId}`)).status).toBe(200);
        const missionDetail = (await viewerCall.call('GET', `/api/goals/${missionId}`)).body.data as GoalData;
        expect(missionDetail.issues?.every((i) => i.project === 'alpha')).toBe(true);
        expect(missionDetail.issues?.length).toBe(1);

        expect((await viewerCall.call('POST', '/api/goals', { title: 'Viewer goal', project: 'alpha' })).status).toBe(
            403
        );
        expect(
            (await outsiderCall.call('POST', '/api/goals', { title: 'Outsider goal', project: 'alpha' })).status
        ).toBe(404);
        const memberGoal = await memberCall.call('POST', '/api/goals', { title: 'Member goal', project: 'alpha' });
        expect(memberGoal.status).toBe(201);
        expect(memberGoal.body.data.parentId).toBe(missionId);

        expect((await memberCall.call('POST', '/api/goals', { title: 'Second mission' })).status).toBe(403);
        expect((await viewerCall.call('PATCH', `/api/goals/${alphaGoalId}`, { status: 'paused' })).status).toBe(403);
        expect((await outsiderCall.call('PATCH', `/api/goals/${alphaGoalId}`, { status: 'paused' })).status).toBe(404);
        expect((await memberCall.call('PATCH', `/api/goals/${alphaGoalId}`, { status: 'paused' })).status).toBe(200);
        expect((await memberCall.call('PATCH', `/api/goals/${missionId}`, { body: 'no' })).status).toBe(403);
        expect((await adminCall.call('PATCH', `/api/goals/${missionId}`, { body: 'yes' })).status).toBe(200);

        expect((await memberCall.call('DELETE', `/api/goals/${betaGoalId}`)).status).toBe(404);
        expect((await memberCall.call('DELETE', `/api/goals/${missionId}`)).status).toBe(403);
        expect(
            (
                await adminCall.call('PATCH', `/api/projects/alpha/issues/${pIssue.body.data.key}`, {
                    goalId: betaGoalId,
                })
            ).status
        ).toBe(400);

        const activity = await server.repo.activity.list({ project: 'alpha' });
        expect(activity.some((a) => a.kind === 'goal.created' && a.actor === admin?.id)).toBe(true);
        const activityList = await adminCall.call('GET', '/api/activity?project=alpha');
        expect(activityList.status).toBe(200);
    });
});
