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

beforeEach(async () => {
    adminCookie = '';
    server = await newTestServer();
    addProject('alpha');
    addProject('beta');
    const issue = server.repo.issue.create({
        project: 'alpha',
        key: 'T-1',
        title: 'Needle alpha task',
        body: 'Searching works in alpha',
        labels: ['searchable'],
    });
    server.repo.issue.create({ project: 'beta', key: 'T-1', title: 'Needle beta secret' });
    server.repo.comment.create(issue.id, { author: 'alice', body: 'Needle comment on alpha' });
    server.repo.run.create({
        project: 'alpha',
        task: 'T-1',
        issueId: issue.id,
        state: 'building',
        data: { title: 'Needle run in alpha' },
    });
    server.repo.agents.upsert('alpha', {
        name: 'needle-bot',
        role: 'builder',
        runner: 'mock',
        model: 'm1',
        skills: [],
        manager: null,
        timeoutMin: 10,
        heartbeatMin: 0,
        wakeTriggers: [],
        instructions: 'Needle instructions',
        source: 'file',
    });
});

afterEach(() => {
    server.close();
    rmSync(server.dir, { recursive: true, force: true });
});

describe('search API', () => {
    test('returns grouped FTS hits for visible projects only and validates query params', async () => {
        const adminCall = await admin();
        const all = await adminCall.call('GET', '/api/search?q=needle');
        expect(all.status).toBe(200);
        expect(all.body.data.issues).toHaveLength(2);
        expect(all.body.data.issues.map((hit: { project: string }) => hit.project).sort()).toEqual(['alpha', 'beta']);
        expect(all.body.data.runs).toHaveLength(1);
        expect(all.body.data.runs[0]).toMatchObject({ title: 'Needle run in alpha', task: 'T-1', snippet: '' });
        expect(all.body.data.runs[0].snippet).not.toContain('{"');
        expect(all.body.data.comments).toHaveLength(1);
        expect(all.body.data.agents).toHaveLength(1);
        expect(all.body.data.issues[0]).toMatchObject(
            expect.objectContaining({ kind: 'issues', issueKey: 'T-1', title: expect.any(String) })
        );

        const member = await server.createUser({
            name: 'Mia',
            email: 'mia-search@example.com',
            project: { name: 'alpha', role: 'member' },
        });
        const visible = await as(member.cookie).call('GET', '/api/search?q=needle');
        expect(visible.status).toBe(200);
        expect(visible.body.data.issues).toHaveLength(1);
        expect(visible.body.data.issues[0].project).toBe('alpha');
        expect(JSON.stringify(visible.body)).not.toContain('beta');
        expect(JSON.stringify(visible.body)).not.toContain('secret');

        const onlyRuns = await as(member.cookie).call('GET', '/api/search?q=needle&kinds=runs&limit=1');
        expect(onlyRuns.status).toBe(200);
        expect(onlyRuns.body.data.issues).toEqual([]);
        expect(onlyRuns.body.data.runs).toHaveLength(1);
        expect(onlyRuns.body.data.comments).toEqual([]);

        const empty = await adminCall.call('GET', '/api/search?q=');
        expect(empty.status).toBe(200);
        expect(empty.body.data).toEqual({ issues: [], runs: [], comments: [], agents: [] });

        const special = await adminCall.call('GET', `/api/search?q=${encodeURIComponent('"needle" OR * (')}`);
        expect(special.status).toBe(200);

        expect((await adminCall.call('GET', '/api/search?q=needle&kinds=bogus')).status).toBe(400);
        expect((await adminCall.call('GET', '/api/search?q=needle&limit=0')).status).toBe(400);
        expect((await adminCall.call('GET', '/api/search?q=needle&limit=51')).status).toBe(400);
        expect((await adminCall.call('GET', `/api/search?q=${'x'.repeat(501)}`)).status).toBe(400);
    });
});
