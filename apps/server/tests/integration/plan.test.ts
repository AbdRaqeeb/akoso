import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerProject } from '@akoso/config';
import { newRegistry } from '@akoso/core';
import { runSync } from '@akoso/shared';
import mockRunner from '../../../../adapters/runners/mock/src/index';
import { newTestServer, TEST_ADMIN } from '../utils/server';

let server: Awaited<ReturnType<typeof newTestServer>>;

function sh(cwd: string, ...args: string[]) {
    const result = runSync(['git', '-C', cwd, ...args]);
    if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
}

function addRepo(name: string): string {
    const repo = join(server.dir, 'repos', name);
    mkdirSync(join(repo, '.akoso'), { recursive: true });
    sh(server.dir, 'init', '-q', '-b', 'main', repo);
    sh(repo, 'config', 'user.email', 'test@example.com');
    sh(repo, 'config', 'user.name', 'Test');
    writeFileSync(join(repo, 'README.md'), '# app\n');
    writeFileSync(
        join(repo, '.akoso', 'config.json'),
        `${JSON.stringify(
            {
                project: name,
                base_branch: 'main',
                tasks: { source: 'native', file: '' },
                agents: { lead: { runner: 'mock', model: '', timeout_min: 5 } },
                isolation: { env_script: '' },
            },
            null,
            4
        )}\n`
    );
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-q', '-m', 'init');
    registerProject(server.db, repo, name);
    return repo;
}

interface PlanDetail {
    id: number;
    plan?: {
        pendingApproval: {
            id: number;
            kind: string;
            status: string;
            subject: string;
            payload: Record<string, unknown>;
            requestedBy: string | null;
        } | null;
        drafts: {
            key: string;
            title: string;
            status: string;
            goalId: number | null;
            labels: string[];
            assignee: string | null;
            blockedBy: string[];
        }[];
    };
}

async function waitForDrafts(goalId: number, count: number, headers: Record<string, string> = {}): Promise<PlanDetail> {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
        const res = await server.call('GET', `/api/goals/${goalId}`, undefined, { headers });
        const detail = res.body.data as PlanDetail | undefined;
        if (detail?.plan && detail.plan.drafts.length >= count && detail.plan.pendingApproval) return detail;
        await Bun.sleep(10);
    }
    throw new Error(`timed out waiting for ${count} draft issues on goal ${goalId}`);
}

beforeEach(async () => {
    const registry = newRegistry();
    registry.registerRunner(mockRunner);
    server = await newTestServer({ registry });
});
afterEach(() => {
    server.close();
    rmSync(server.dir, { recursive: true, force: true });
});

describe('lead plan API', () => {
    test('plans a project goal into draft issues with blockers, approval and approval moves them to todo', async () => {
        const repo = addRepo('alpha');
        const admin = server.authAdmin.users().find((u) => u.email === TEST_ADMIN.email);
        const goal = await server.call('POST', '/api/goals', { title: 'Auth', project: 'alpha', body: 'Login works' });
        const goalId = goal.body.data.id as number;
        const existing = await server.call('POST', '/api/projects/alpha/issues', { title: 'Existing setup' });
        expect(existing.status).toBe(201);

        const started = await server.call('POST', `/api/goals/${goalId}/plan`, {});
        expect(started.status).toBe(202);
        expect(started.body.data).toEqual({ goalId, project: 'alpha', started: true });

        const detail = await waitForDrafts(goalId, 3);
        const drafts = detail.plan?.drafts ?? [];
        expect(drafts.map((i) => i.key)).toEqual(['T-2', 'T-3', 'T-4']);
        for (const issue of drafts) {
            expect(issue.status).toBe('backlog');
            expect(issue.goalId).toBe(goalId);
            expect(issue.labels).toContain('draft');
        }
        expect(drafts[0]).toMatchObject({ assignee: 'researcher', blockedBy: [] });
        expect(drafts[1]).toMatchObject({ assignee: 'builder', blockedBy: ['T-2'] });
        expect(drafts[2]).toMatchObject({ assignee: 'verifier', blockedBy: ['T-3'] });
        const approval = detail.plan?.pendingApproval;
        expect(approval).toMatchObject({
            kind: 'plan',
            status: 'pending',
            subject: `goal:${goalId}`,
            requestedBy: admin?.id ?? null,
        });
        expect(approval?.payload).toMatchObject({
            goalId,
            project: 'alpha',
            issueKeys: ['T-2', 'T-3', 'T-4'],
        });
        expect(sh(repo, 'status', '--porcelain')).toBe('');

        const approved = await server.call('POST', `/api/goals/${goalId}/approve`, {});
        expect(approved.status).toBe(200);
        expect(approved.body.data.approval).toMatchObject({
            id: approval?.id,
            status: 'approved',
            decidedBy: admin?.id,
        });
        expect(approved.body.data.approval.decidedAt).toBeTruthy();
        expect(approved.body.data.issues.map((i: { key: string }) => i.key)).toEqual(['T-2', 'T-3', 'T-4']);
        for (const issue of approved.body.data.issues as { status: string; labels: string[] }[]) {
            expect(issue.status).toBe('todo');
            expect(issue.labels).not.toContain('draft');
        }
        const issue = await server.call('GET', '/api/projects/alpha/issues/T-3');
        expect(issue.body.data).toMatchObject({ status: 'todo', blockedBy: ['T-2'], goalId });
        expect(issue.body.data.labels).not.toContain('draft');

        const after = (await server.call('GET', `/api/goals/${goalId}`)).body.data as PlanDetail;
        expect(after.plan?.pendingApproval).toBeNull();
        expect(after.plan?.drafts).toEqual([]);
        const again = await server.call('POST', `/api/goals/${goalId}/approve`, {});
        expect(again.status).toBe(400);
        expect(again.body.message).toContain('no draft plan');
        expect((await server.call('POST', `/api/goals/${goalId}/plan`, { project: 'other' })).status).toBe(400);
        expect((await server.call('POST', `/api/goals/${goalId}/plan`, { project: '' })).status).toBe(400);
    });

    test('access: viewers cannot plan or approve, hidden projects 404, mission is admin-only', async () => {
        addRepo('alpha');
        addRepo('beta');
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
        const as = (cookie: string) => ({
            call: (method: string, path: string, json?: unknown) =>
                server.call(method, path, json, { headers: { cookie } }),
        });
        const viewerCall = as(viewer.cookie);
        const memberCall = as(member.cookie);
        const outsiderCall = as(outsider.cookie);

        const goal = await server.call('POST', '/api/goals', { title: 'Auth', project: 'alpha' });
        const goalId = goal.body.data.id as number;
        const mission = await server.call('POST', '/api/goals', { title: 'Mission' });
        const missionId = mission.body.data.id as number;

        expect((await viewerCall.call('POST', `/api/goals/${goalId}/plan`, {})).status).toBe(403);
        expect((await viewerCall.call('POST', `/api/goals/${goalId}/approve`, {})).status).toBe(403);
        expect((await outsiderCall.call('POST', `/api/goals/${goalId}/plan`, {})).status).toBe(404);
        expect((await outsiderCall.call('POST', `/api/goals/${goalId}/approve`, {})).status).toBe(404);
        expect((await outsiderCall.call('GET', `/api/goals/${goalId}`)).status).toBe(404);
        expect((await memberCall.call('POST', `/api/goals/${goalId}/plan`, { project: 'beta' })).status).toBe(400);

        const memberPlan = await memberCall.call('POST', `/api/goals/${goalId}/plan`, {});
        expect(memberPlan.status).toBe(202);
        const detail = await waitForDrafts(goalId, 3);
        expect(detail.plan?.pendingApproval?.requestedBy).toBe(member.id);
        // The viewer can read the drafts but sees no write controls via the API.
        expect((await viewerCall.call('GET', `/api/goals/${goalId}`)).status).toBe(200);
        const memberApprove = await memberCall.call('POST', `/api/goals/${goalId}/approve`, {});
        expect(memberApprove.status).toBe(200);
        expect(memberApprove.body.data.approval.decidedBy).toBe(member.id);

        expect((await memberCall.call('POST', `/api/goals/${missionId}/plan`, {})).status).toBe(403);
        expect((await memberCall.call('POST', `/api/goals/${missionId}/approve`, {})).status).toBe(403);
        expect((await viewerCall.call('POST', `/api/goals/${missionId}/plan`, {})).status).toBe(403);
        expect((await outsiderCall.call('POST', `/api/goals/${missionId}/plan`, {})).status).toBe(403);
        const ambiguous = await server.call('POST', `/api/goals/${missionId}/plan`, {});
        expect(ambiguous.status).toBe(400);
        expect(ambiguous.body.message).toContain('mission across');
        expect((await server.call('POST', `/api/goals/${missionId}/plan`, { project: 'ghost' })).status).toBe(400);
        const missionPlan = await server.call('POST', `/api/goals/${missionId}/plan`, { project: 'beta' });
        expect(missionPlan.status).toBe(202);
        expect(missionPlan.body.data).toEqual({ goalId: missionId, project: 'beta', started: true });
        const missionDetail = await waitForDrafts(missionId, 3);
        expect(missionDetail.plan?.pendingApproval?.requestedBy).toBe(admin?.id ?? null);
        expect(missionDetail.plan?.drafts.every((issue) => issue.goalId === missionId)).toBe(true);
        expect((await memberCall.call('POST', `/api/goals/${missionId}/approve`, {})).status).toBe(403);
        const approved = await server.call('POST', `/api/goals/${missionId}/approve`, {});
        expect(approved.status).toBe(200);
        expect(approved.body.data.issues).toHaveLength(3);
    });
});
