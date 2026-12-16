import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, rmSync } from 'node:fs';
import { nowIso } from '@akoso/shared';
import { newTestServer, TEST_ADMIN } from '../utils/server';

const servers: Array<Awaited<ReturnType<typeof newTestServer>>> = [];
async function start(options: Parameters<typeof newTestServer>[0] = {}) {
    const server = await newTestServer(options);
    servers.push(server);
    return server;
}

afterEach(() => {
    for (const server of servers.splice(0)) {
        server.close();
        rmSync(server.dir, { recursive: true, force: true });
    }
});

const H = 'http://box:4500';

describe('setup', () => {
    test('works from loopback, adopts existing projects and works only once', async () => {
        const server = await start({ autoSetup: false });
        const now = nowIso();
        server.db.run("INSERT INTO projects (name, path, created_at, updated_at) VALUES ('legacy', ?, ?, ?)", [
            server.dir,
            now,
            now,
        ]);

        const status = await server.call('GET', '/api/setup');
        expect(status.status).toBe(200);
        expect(status.body.data).toMatchObject({ needsSetup: true, codeRequired: false, loopback: true });

        const first = await server.call('POST', '/api/setup', TEST_ADMIN);
        expect(first.status).toBe(201);
        expect(first.body.data).toMatchObject({ email: TEST_ADMIN.email, role: 'admin' });

        const user = server.db.query('SELECT id, role FROM "user" WHERE email = ?').get(TEST_ADMIN.email) as {
            id: string;
            role: string;
        };
        expect(user.role).toBe('admin');
        const project = server.db.query('SELECT workspace_id FROM projects WHERE name = ?').get('legacy') as {
            workspace_id: string | null;
        };
        expect(project.workspace_id).toBeTruthy();
        expect(
            server.db.query('SELECT role FROM project_members WHERE project = ? AND user_id = ?').get('legacy', user.id)
        ).toEqual({ role: 'owner' });

        const second = await server.call('POST', '/api/setup', TEST_ADMIN);
        expect(second.status).toBe(409);
        expect((await server.call('GET', '/api/setup')).body.data.needsSetup).toBe(false);
    });

    test('requires the one-time setup code from a non-loopback address', async () => {
        const server = await start({ autoSetup: false });
        const remoteStatus = await server.call('GET', `${H}/api/setup`);
        expect(remoteStatus.status).toBe(200);
        expect(remoteStatus.body.data).toMatchObject({ needsSetup: true, codeRequired: true, loopback: false });
        expect(JSON.stringify(remoteStatus.body)).not.toContain(server.authAdmin.setupCode());

        const missing = await server.call('POST', `${H}/api/setup`, TEST_ADMIN);
        expect(missing.status).toBe(403);
        const wrong = await server.call('POST', `${H}/api/setup`, { ...TEST_ADMIN, code: 'nope' });
        expect(wrong.status).toBe(403);

        const code = server.authAdmin.setupCode();
        expect(existsSync(server.setupCodeFile)).toBe(true);
        const ok = await server.call('POST', `${H}/api/setup`, { ...TEST_ADMIN, code });
        expect(ok.status).toBe(201);
        expect(existsSync(server.setupCodeFile)).toBe(false);
    });

    test('local bypass on and off', async () => {
        const on = await start({ localBypass: true });
        expect((await on.call('GET', '/api/projects')).status).toBe(200);
        expect((await on.call('GET', `${H}/api/projects`)).status).toBe(401);

        const off = await start({ localBypass: false });
        expect((await off.call('GET', '/api/projects')).status).toBe(401);
        const cookie = await off.login(TEST_ADMIN.email, TEST_ADMIN.password);
        const me = await off.call('GET', '/api/me', undefined, { headers: { cookie } });
        expect(me.status).toBe(200);
        expect(me.body.data).toMatchObject({ email: TEST_ADMIN.email, role: 'admin' });
        expect((await off.call('GET', '/api/projects', undefined, { headers: { cookie } })).status).toBe(200);
    });

    test('no users: local bypass does not act as admin and pages go to /setup', async () => {
        const server = await start({ autoSetup: false, localBypass: true });
        expect((await server.call('GET', '/api/projects')).status).toBe(401);
        const page = await server.request('/');
        expect(page.status).toBe(303);
        expect(page.headers.get('location')).toBe('/setup?next=%2F');
    });

    test('no users: web app assets are served, not redirected to /setup', async () => {
        const server = await start({ autoSetup: false, localBypass: true });
        for (const path of ['/assets/index.js', '/favicon.ico', '/apple-touch-icon.png', '/site.webmanifest']) {
            const asset = await server.request(path);
            expect(asset.status).not.toBe(303);
            expect(asset.headers.get('location')).toBeNull();
        }
    });
});

describe('accounts', () => {
    test('login, session, logout', async () => {
        const server = await start({ localBypass: false });
        const cookie = await server.login(TEST_ADMIN.email, TEST_ADMIN.password);
        expect(cookie).toContain('akoso_session=');
        const me = await server.call('GET', '/api/me', undefined, { headers: { cookie } });
        expect(me.status).toBe(200);
        expect(me.body.data).toMatchObject({ name: TEST_ADMIN.name, email: TEST_ADMIN.email, role: 'admin' });

        const out = await server.call('POST', '/api/logout', undefined, { headers: { cookie } });
        expect(out.status).toBe(200);
        expect((await server.call('GET', '/api/me', undefined, { headers: { cookie } })).status).toBe(401);
    });

    test('invite accept creates a user, is one-time and can grant admin', async () => {
        const server = await start();
        const invited = await server.call('POST', '/api/users/invites', {
            email: 'New@Example.com',
            name: 'New Person',
        });
        expect(invited.status).toBe(201);
        expect(invited.body.data.email).toBe('new@example.com');
        expect(invited.body.data.url).toContain(`/invite/${invited.body.data.token}`);
        expect(server.emails.at(-1)?.to).toBe('new@example.com');
        expect(server.emails.at(-1)?.text).toContain(invited.body.data.url);

        const pending = await server.call('GET', '/api/users/invites');
        expect(pending.body.data.map((i: { email: string }) => i.email)).toEqual(['new@example.com']);
        const info = await server.call('GET', `/api/invites/${invited.body.data.token}`);
        expect(info.status).toBe(200);
        expect(info.body.data.email).toBe('new@example.com');

        const accepted = await server.call('POST', `/api/invites/${invited.body.data.token}/accept`, {
            name: 'New Name',
            password: 'password123',
        });
        expect(accepted.status).toBe(201);
        expect(accepted.body.data).toMatchObject({ name: 'New Name', email: 'new@example.com', role: 'user' });
        const again = await server.call('POST', `/api/invites/${invited.body.data.token}/accept`, {
            name: 'Again',
            password: 'password123',
        });
        expect(again.status).toBe(400);
        expect((await server.call('GET', '/api/users/invites')).body.data).toEqual([]);

        const cookie = await server.login('new@example.com', 'password123');
        const me = await server.call('GET', '/api/me', undefined, { headers: { cookie } });
        expect(me.body.data).toMatchObject({ name: 'New Name', role: 'user' });

        const adminInvite = await server.call('POST', '/api/users/invites', {
            email: 'boss@example.com',
            admin: true,
        });
        const boss = await server.call('POST', `/api/invites/${adminInvite.body.data.token}/accept`, {
            name: 'Boss',
            password: 'password123',
        });
        expect(boss.status).toBe(201);
        expect(boss.body.data.role).toBe('admin');
    });

    test('password reset link is one-time and changes the password', async () => {
        const server = await start();
        const users = await server.call('GET', '/api/users');
        const admin = users.body.data.find((u: { email: string }) => u.email === TEST_ADMIN.email);
        const reset = await server.call('POST', `/api/users/${admin.id}/reset-password`);
        expect(reset.status).toBe(200);
        expect(reset.body.data.url).toContain(`/reset/${reset.body.data.token}`);
        expect(server.emails.at(-1)?.to).toBe(TEST_ADMIN.email);

        const info = await server.call('GET', `/api/password-reset/${reset.body.data.token}`);
        expect(info.status).toBe(200);
        expect(info.body.data.email).toBe(TEST_ADMIN.email);

        const changed = await server.call('POST', `/api/password-reset/${reset.body.data.token}`, {
            password: 'newpassword123',
        });
        expect(changed.status).toBe(200);
        await expect(server.login(TEST_ADMIN.email, TEST_ADMIN.password)).rejects.toThrow();
        const cookie = await server.login(TEST_ADMIN.email, 'newpassword123');
        expect((await server.call('GET', '/api/me', undefined, { headers: { cookie } })).status).toBe(200);
        const reused = await server.call('POST', `/api/password-reset/${reset.body.data.token}`, {
            password: 'anotherpassword',
        });
        expect(reused.status).toBe(400);
    });

    test('API key is shown once, works as a Bearer on a remote request and can be revoked', async () => {
        const server = await start();
        const created = await server.call('POST', '/api/keys', { name: 'laptop' });
        expect(created.status).toBe(201);
        expect(created.body.data.key.length).toBeGreaterThan(20);
        expect(created.body.data.name).toBe('laptop');

        const listed = await server.call('GET', '/api/keys');
        expect(listed.body.data[0]).toMatchObject({ id: created.body.data.id, name: 'laptop' });
        expect(listed.body.data[0].key).toBeUndefined();

        const remote = await server.call('GET', `${H}/api/projects`, undefined, {
            headers: { authorization: `Bearer ${created.body.data.key}` },
        });
        expect(remote.status).toBe(200);
        expect(
            (await server.call('GET', `${H}/api/projects`, undefined, { headers: { authorization: 'Bearer nope' } }))
                .status
        ).toBe(401);

        const revoked = await server.call('DELETE', `/api/keys/${created.body.data.id}`);
        expect(revoked.status).toBe(200);
        expect(
            (
                await server.call('GET', `${H}/api/projects`, undefined, {
                    headers: { authorization: `Bearer ${created.body.data.key}` },
                })
            ).status
        ).toBe(401);
    });
});
