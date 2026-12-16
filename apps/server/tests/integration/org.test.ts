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
    upsertAgent('alpha', 'lead', 'lead', null);
    upsertAgent('alpha', 'builder', 'builder', 'lead');
    upsertAgent('beta', 'secret-agent', 'builder', null);
    server.repo.issue.create({
        project: 'alpha',
        key: 'T-1',
        title: 'Build org page',
        status: 'in_progress',
        assignee: 'builder',
    });
});

afterEach(() => {
    server.close();
    rmSync(server.dir, { recursive: true, force: true });
});

describe('org API', () => {
    test('returns the visible org tree and hides inaccessible projects and portfolios', async () => {
        const adminCall = await admin();
        const all = await adminCall.call('GET', '/api/org');
        expect(all.status).toBe(200);
        expect(all.body.data.projects).toEqual(['alpha', 'beta']);
        expect(all.body.data.agents).toHaveLength(3);
        expect(all.body.data.roots).toHaveLength(2);
        expect(all.body.data.counts).toEqual({ total: 3, working: 1, idle: 2, paused: 0 });
        const lead = all.body.data.roots.find((node: { name: string }) => node.name === 'lead');
        expect(lead.children.map((node: { name: string }) => node.name)).toEqual(['builder']);
        expect(lead.children[0].currentTask).toMatchObject({ key: 'T-1', title: 'Build org page' });
        expect(lead.children[0].openAssignedIssues).toBe(1);

        const filtered = await adminCall.call('GET', '/api/org?project=beta');
        expect(filtered.status).toBe(200);
        expect(filtered.body.data.agents.map((agent: { name: string }) => agent.name)).toEqual(['secret-agent']);

        const member = await server.createUser({
            name: 'Mia',
            email: 'mia-org@example.com',
            project: { name: 'alpha', role: 'member' },
        });
        const outsider = await server.createUser({ name: 'Otto', email: 'otto-org@example.com' });
        const memberOrg = await as(member.cookie).call('GET', '/api/org');
        expect(memberOrg.status).toBe(200);
        expect(memberOrg.body.data.projects).toEqual(['alpha']);
        expect(JSON.stringify(memberOrg.body)).not.toContain('secret-agent');
        expect((await as(member.cookie).call('GET', '/api/org?project=beta')).status).toBe(404);

        const created = await adminCall.call('POST', '/api/portfolios', { name: 'Mobile' });
        expect(created.status).toBe(201);
        const portfolioId = created.body.data.id as string;
        await adminCall.call('POST', `/api/portfolios/${portfolioId}/projects/alpha`);
        await adminCall.call('POST', `/api/portfolios/${portfolioId}/projects/beta`);
        const memberPortfolio = await as(member.cookie).call('GET', `/api/org?portfolio=${portfolioId}`);
        expect(memberPortfolio.status).toBe(200);
        expect(memberPortfolio.body.data.projects).toEqual(['alpha']);
        expect(memberPortfolio.body.data.portfolioId).toBe(portfolioId);
        expect((await as(outsider.cookie).call('GET', `/api/org?portfolio=${portfolioId}`)).status).toBe(404);
        expect((await adminCall.call('GET', '/api/org?portfolio=ghost')).status).toBe(404);
        expect((await adminCall.call('GET', '/api/org?project=ghost')).status).toBe(404);
        expect((await adminCall.call('GET', '/api/org?project=')).status).toBe(400);
        expect((await adminCall.call('GET', '/api/org?portfolio=%20')).status).toBe(400);
    });
});
