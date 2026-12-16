import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { nowIso } from '@akoso/shared';
import { signWebhookBody } from '../../src/lib/signature';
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

async function admin() {
    const cookie = await adminCookie();
    return as(cookie);
}

let cachedAdminCookie = '';
async function adminCookie(): Promise<string> {
    if (!cachedAdminCookie) cachedAdminCookie = await server.login(TEST_ADMIN.email, TEST_ADMIN.password);
    return cachedAdminCookie;
}

function as(cookie: string) {
    return {
        call: (method: string, path: string, json?: unknown) =>
            server.call(method, path, json, { headers: { cookie } }),
    };
}

const sample = (overrides: Record<string, unknown> = {}) => ({
    name: 'Daily report',
    cron: '0 9 * * *',
    issueTemplate: {
        title: 'Report {{payload.who}} for {{date}}',
        body: 'By {{payload.who}} on {{payload.meta.day}}',
        labels: ['report'],
        acceptance: ['Report exists'],
        priority: 1,
    },
    assignee: 'builder',
    ...overrides,
});

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON payloads
type Loose = any;

async function postWebhook(
    id: number | string,
    body: string,
    headers: Record<string, string> = {}
): Promise<{ status: number; body: { message?: string; data?: Loose }; raw: string }> {
    const res = await server.app.request(`/hooks/routines/${id}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body,
    });
    const raw = await res.text();
    let parsed: { message?: string; data?: Loose } = {};
    try {
        parsed = JSON.parse(raw) as { message?: string; data?: Loose };
    } catch {
        /* not JSON */
    }
    return { status: res.status, body: parsed, raw };
}

beforeEach(async () => {
    cachedAdminCookie = '';
    server = await newTestServer();
    addProject('alpha');
    addProject('beta');
});
afterEach(() => {
    server.close();
    rmSync(server.dir, { recursive: true, force: true });
});

describe('routines API', () => {
    test('CRUD, validation, secret rotation, manual trigger and webhook trigger with payload substitution', async () => {
        const adminCall = await admin();
        const created = await adminCall.call('POST', '/api/projects/alpha/routines', sample());
        expect(created.status).toBe(201);
        const routine = created.body.data as {
            id: number;
            project: string;
            name: string;
            cron: string;
            webhookSecret: string;
            issueTemplate: Record<string, unknown>;
            assignee: string;
            enabled: boolean;
            lastRunAt: string | null;
        };
        expect(routine).toMatchObject({
            project: 'alpha',
            name: 'Daily report',
            cron: '0 9 * * *',
            assignee: 'builder',
            enabled: true,
            lastRunAt: null,
        });
        expect(routine.webhookSecret).toMatch(/^[0-9a-f]{64}$/);
        expect(routine.issueTemplate).toEqual({
            title: 'Report {{payload.who}} for {{date}}',
            body: 'By {{payload.who}} on {{payload.meta.day}}',
            labels: ['report'],
            acceptance: ['Report exists'],
            priority: 1,
        });

        expect((await adminCall.call('POST', '/api/projects/alpha/routines', sample())).status).toBe(409);
        expect(
            (
                await adminCall.call(
                    'POST',
                    '/api/projects/alpha/routines',
                    sample({ name: 'Bad cron', cron: '99 * * * *' })
                )
            ).status
        ).toBe(400);
        expect(
            (
                await adminCall.call(
                    'POST',
                    '/api/projects/alpha/routines',
                    sample({ name: 'Missing title', issueTemplate: { title: ' ' } })
                )
            ).status
        ).toBe(400);
        expect(
            (
                await adminCall.call(
                    'POST',
                    '/api/projects/alpha/routines',
                    sample({ name: 'Bad priority', issueTemplate: { title: 'x', priority: 9 } })
                )
            ).status
        ).toBe(400);
        expect((await adminCall.call('POST', '/api/projects/alpha/routines', sample({ assignee: '' }))).status).toBe(
            400
        );
        expect((await adminCall.call('POST', '/api/projects/ghost/routines', sample())).status).toBe(404);
        const badJson = await server.app.request('/api/projects/alpha/routines', {
            method: 'POST',
            headers: { cookie: await adminCookie(), 'content-type': 'application/json' },
            body: 'not json',
        });
        expect(badJson.status).toBe(400);

        const listed = await adminCall.call('GET', '/api/projects/alpha/routines');
        expect(listed.status).toBe(200);
        expect((listed.body.data as { id: number }[]).map((r) => r.id)).toEqual([routine.id]);
        const shown = await adminCall.call('GET', `/api/projects/alpha/routines/${routine.id}`);
        expect(shown.status).toBe(200);
        expect(shown.body.data.id).toBe(routine.id);

        const patched = await adminCall.call('PATCH', `/api/projects/alpha/routines/${routine.id}`, {
            cron: '*/5 * * * *',
            enabled: false,
            assignee: null,
            issueTemplate: { ...routine.issueTemplate, priority: 2 },
        });
        expect(patched.status).toBe(200);
        expect(patched.body.data).toMatchObject({ cron: '*/5 * * * *', enabled: false, assignee: null });
        expect(patched.body.data.issueTemplate.priority).toBe(2);
        expect(
            (await adminCall.call('PATCH', `/api/projects/alpha/routines/${routine.id}`, { cron: 'nope' })).status
        ).toBe(400);
        expect(
            (await adminCall.call('PATCH', `/api/projects/alpha/routines/${routine.id}`, { name: 'Daily report' }))
                .status
        ).toBe(200);

        // Disabled routines cannot be triggered manually.
        expect((await adminCall.call('POST', `/api/projects/alpha/routines/${routine.id}/trigger`, {})).status).toBe(
            409
        );

        const rotated = await adminCall.call('PATCH', `/api/projects/alpha/routines/${routine.id}`, {
            enabled: true,
            assignee: 'builder',
            rotateSecret: true,
        });
        expect(rotated.status).toBe(200);
        expect(rotated.body.data.webhookSecret).not.toBe(routine.webhookSecret);
        expect(rotated.body.data.enabled).toBe(true);
        const secret = rotated.body.data.webhookSecret as string;

        // Manual trigger substitutes date/payload and creates a todo issue assigned to the routine agent.
        const manual = await adminCall.call('POST', `/api/projects/alpha/routines/${routine.id}/trigger`, {
            payload: { who: 'Miles', meta: { day: 'Wednesday' } },
        });
        expect(manual.status).toBe(201);
        expect(manual.body.data.issue).toMatchObject({
            title: `Report Miles for ${new Date().toISOString().slice(0, 10)}`,
            body: 'By Miles on Wednesday',
            labels: ['report'],
            acceptance: ['Report exists'],
            priority: 2,
            assignee: 'builder',
            status: 'todo',
            source: 'routine',
            sourceRef: `routine:${routine.id}`,
        });
        expect(manual.body.data.key).toBe(manual.body.data.issue.key);
        expect(manual.body.data.routine.lastRunAt).not.toBeNull();

        const fetched = await adminCall.call('GET', `/api/projects/alpha/issues/${manual.body.data.issue.key}`);
        expect(fetched.status).toBe(200);
        expect(fetched.body.data.source).toBe('routine');
        expect(fetched.body.data.assignee).toBe('builder');

        // Webhook: exact raw body HMAC with X-Akoso-Signature: sha256=<hex>, no cookie needed.
        const webhookBody = JSON.stringify({ who: 'Ada', meta: { day: 'Monday' } });
        const wrong = await postWebhook(routine.id, webhookBody, {
            'x-akoso-signature': signWebhookBody('wrong-secret', webhookBody),
        });
        expect(wrong.status).toBe(401);
        expect(wrong.body.data).toBeNull();
        const missing = await postWebhook(routine.id, webhookBody);
        expect(missing.status).toBe(401);
        const garbled = await postWebhook(routine.id, webhookBody, { 'x-akoso-signature': 'sha256=not-a-digest' });
        expect(garbled.status).toBe(401);
        const partial = await postWebhook(routine.id, webhookBody, { 'x-akoso-signature': 'sha1=abc' });
        expect(partial.status).toBe(401);

        const signed = signWebhookBody(secret, webhookBody);
        const tampered = await postWebhook(routine.id, JSON.stringify({ who: 'Eve', meta: {} }), {
            'x-akoso-signature': signed,
        });
        expect(tampered.status).toBe(401);

        const ok = await postWebhook(routine.id, webhookBody, { 'x-akoso-signature': signed });
        expect(ok.status).toBe(200);
        expect(ok.body.data.issue).toMatchObject({
            title: `Report Ada for ${new Date().toISOString().slice(0, 10)}`,
            body: 'By Ada on Monday',
            assignee: 'builder',
            source: 'routine',
            status: 'todo',
        });
        expect(ok.body.data.key).toBe(ok.body.data.issue.key);
        expect(ok.body.data.routine.id).toBe(routine.id);

        // Also accepts GitHub-style header and a bare hex digest.
        const ghBody = JSON.stringify({ who: 'Grace', meta: { day: 'Friday' } });
        const gh = await postWebhook(routine.id, ghBody, {
            'x-hub-signature-256': signWebhookBody(secret, ghBody),
        });
        expect(gh.status).toBe(200);
        expect(gh.body.data.issue.body).toBe('By Grace on Friday');
        const bareBody = JSON.stringify({ who: 'Linus', meta: { day: 'Sunday' } });
        const bare = await postWebhook(routine.id, bareBody, {
            'x-akoso-signature': signWebhookBody(secret, bareBody).slice('sha256='.length),
        });
        expect(bare.status).toBe(200);

        // Invalid JSON with a valid signature is a bad request, not an auth error.
        const badPayload = 'not json';
        const bad = await postWebhook(routine.id, badPayload, {
            'x-akoso-signature': signWebhookBody(secret, badPayload),
        });
        expect(bad.status).toBe(400);

        // Unknown, disabled and deleted routines are 404 before signature checks.
        expect((await postWebhook(999, webhookBody, { 'x-akoso-signature': signed })).status).toBe(404);
        expect((await postWebhook('abc', webhookBody, { 'x-akoso-signature': signed })).status).toBe(404);
        await adminCall.call('PATCH', `/api/projects/alpha/routines/${routine.id}`, { enabled: false });
        expect((await postWebhook(routine.id, webhookBody, { 'x-akoso-signature': signed })).status).toBe(404);

        const activity = server.repo.activity.list({ project: 'alpha' });
        const kinds = activity.map((a) => a.kind);
        expect(kinds).toContain('routine.created');
        expect(kinds).toContain('routine.triggered');
        expect(kinds).toContain('routine.updated');
        expect(JSON.stringify(activity)).not.toContain(secret);

        const removed = await adminCall.call('DELETE', `/api/projects/alpha/routines/${routine.id}`);
        expect(removed.status).toBe(200);
        expect(removed.body.data).toEqual({ removed: true });
        expect((await adminCall.call('GET', `/api/projects/alpha/routines/${routine.id}`)).status).toBe(404);
        expect((await adminCall.call('DELETE', `/api/projects/alpha/routines/${routine.id}`)).status).toBe(404);
    });

    test('access: view for list/get, edit_issue for mutations, non-visible projects 404', async () => {
        const adminCall = await admin();
        const alpha = await adminCall.call('POST', '/api/projects/alpha/routines', sample({ name: 'Alpha' }));
        const beta = await adminCall.call('POST', '/api/projects/beta/routines', sample({ name: 'Beta' }));
        const alphaId = alpha.body.data.id as number;
        const betaId = beta.body.data.id as number;

        const owner = await server.createUser({
            name: 'Olive',
            email: 'owner-routine@example.com',
            project: { name: 'alpha', role: 'owner' },
        });
        const member = await server.createUser({
            name: 'Miles',
            email: 'member-routine@example.com',
            project: { name: 'alpha', role: 'member' },
        });
        const viewer = await server.createUser({
            name: 'Vera',
            email: 'viewer-routine@example.com',
            project: { name: 'alpha', role: 'viewer' },
        });
        const outsider = await server.createUser({ name: 'Otto', email: 'outsider-routine@example.com' });
        const ownerCall = as(owner.cookie);
        const memberCall = as(member.cookie);
        const viewerCall = as(viewer.cookie);
        const outsiderCall = as(outsider.cookie);

        for (const [label, client] of [
            ['owner', ownerCall],
            ['member', memberCall],
            ['viewer', viewerCall],
        ] as const) {
            expect((await client.call('GET', '/api/projects/alpha/routines')).status).toBe(200);
            expect((await client.call('GET', `/api/projects/alpha/routines/${alphaId}`)).status).toBe(200);
            expect((await client.call('GET', `/api/projects/alpha/routines/${betaId}`)).status).toBe(404);
            expect((await client.call('GET', '/api/projects/beta/routines')).status).toBe(404);
            expect((await client.call('GET', '/api/routines')).body.data.map((r: { id: number }) => r.id)).toEqual([
                alphaId,
            ]);
            void label;
        }

        for (const client of [outsiderCall]) {
            expect((await client.call('GET', '/api/projects/alpha/routines')).status).toBe(404);
            expect((await client.call('GET', `/api/projects/alpha/routines/${alphaId}`)).status).toBe(404);
            expect((await client.call('GET', '/api/routines')).status).toBe(200);
            expect((await client.call('GET', '/api/routines')).body.data).toEqual([]);
            expect((await client.call('POST', '/api/projects/alpha/routines', sample({ name: 'No' }))).status).toBe(
                404
            );
        }

        // Viewer cannot mutate or trigger.
        expect((await viewerCall.call('POST', '/api/projects/alpha/routines', sample({ name: 'Viewer' }))).status).toBe(
            403
        );
        expect(
            (await viewerCall.call('PATCH', `/api/projects/alpha/routines/${alphaId}`, { enabled: false })).status
        ).toBe(403);
        expect((await viewerCall.call('DELETE', `/api/projects/alpha/routines/${alphaId}`)).status).toBe(403);
        expect((await viewerCall.call('POST', `/api/projects/alpha/routines/${alphaId}/trigger`, {})).status).toBe(403);

        // Members and owners can create, edit and trigger; cross-project ids are hidden.
        const memberCreated = await memberCall.call('POST', '/api/projects/alpha/routines', sample({ name: 'Member' }));
        expect(memberCreated.status).toBe(201);
        expect(
            (await memberCall.call('PATCH', `/api/projects/alpha/routines/${alphaId}`, { enabled: false })).status
        ).toBe(200);
        expect(
            (await memberCall.call('PATCH', `/api/projects/alpha/routines/${betaId}`, { enabled: false })).status
        ).toBe(404);
        expect((await memberCall.call('POST', `/api/projects/alpha/routines/${alphaId}/trigger`, {})).status).toBe(409);
        expect(
            (await memberCall.call('POST', `/api/projects/alpha/routines/${memberCreated.body.data.id}/trigger`, {}))
                .status
        ).toBe(201);
        expect(
            (await ownerCall.call('DELETE', `/api/projects/alpha/routines/${memberCreated.body.data.id}`)).status
        ).toBe(200);
        expect((await ownerCall.call('DELETE', `/api/projects/alpha/routines/${betaId}`)).status).toBe(404);
        expect((await outsiderCall.call('DELETE', `/api/projects/alpha/routines/${alphaId}`)).status).toBe(404);

        // Admin can see and mutate both projects.
        expect((await adminCall.call('GET', '/api/routines')).body.data.map((r: { id: number }) => r.id)).toEqual([
            alphaId,
            betaId,
        ]);
        expect((await adminCall.call('DELETE', `/api/projects/beta/routines/${betaId}`)).status).toBe(200);
    });

    test('webhook works without cookies even when local bypass is off, while API routes still require auth', async () => {
        const strict = await newTestServer({ localBypass: false });
        try {
            const now = nowIso();
            strict.db.run('INSERT INTO projects (name, path, created_at, updated_at) VALUES (?, ?, ?, ?)', [
                'alpha',
                strict.dir,
                now,
                now,
            ]);
            const cookie = await strict.login(TEST_ADMIN.email, TEST_ADMIN.password);
            const created = await strict.call('POST', '/api/projects/alpha/routines', sample(), {
                headers: { cookie },
            });
            expect(created.status).toBe(201);
            const routine = created.body.data as { id: number; webhookSecret: string };
            const body = JSON.stringify({ who: 'Ada', meta: { day: 'Tuesday' } });
            const res = await strict.app.request(`/hooks/routines/${routine.id}`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'x-akoso-signature': signWebhookBody(routine.webhookSecret, body),
                },
                body,
            });
            expect(res.status).toBe(200);
            const payload = (await res.json()) as { data: { issue: { key: string; body: string } } };
            expect(payload.data.issue.body).toBe('By Ada on Tuesday');
            expect((await strict.call('GET', '/api/projects/alpha/routines')).status).toBe(401);
            // invalid signature also stays 401 (not 403/redirect)
            const rejected = await strict.app.request(`/hooks/routines/${routine.id}`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-akoso-signature': 'sha256=deadbeef' },
                body,
            });
            expect(rejected.status).toBe(401);
        } finally {
            strict.close();
            rmSync(strict.dir, { recursive: true, force: true });
        }
    });
});
