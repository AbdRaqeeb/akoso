import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { nowIso } from '@akoso/shared';
import { newTestServer, TEST_ADMIN } from '../utils/server';

type Role = 'owner' | 'member' | 'viewer' | 'outsider' | 'admin';
// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON payloads
type Loose = any;
type CallResult = { status: number; body: { message?: string; data?: Loose } };
type Call = (method: string, path: string, json?: unknown) => Promise<CallResult>;

let server: Awaited<ReturnType<typeof newTestServer>>;
let savedEnv: NodeJS.ProcessEnv;
let adminId = '';
let roles: Record<Role, { call: Call }>;

function addProject(name: string): void {
    const now = nowIso();
    server.db.run('INSERT INTO projects (name, path, created_at, updated_at) VALUES (?, ?, ?, ?)', [
        name,
        server.dir,
        now,
        now,
    ]);
}

beforeEach(async () => {
    savedEnv = { ...process.env };
    server = await newTestServer();
    process.env.XDG_CONFIG_HOME = join(server.dir, 'config');
    process.env.LOCALAPPDATA = join(server.dir, 'local');
    addProject('alpha');
    addProject('beta');
    const admin = server.authAdmin.users().find((user) => user.email === TEST_ADMIN.email);
    adminId = admin?.id ?? '';
    const owner = await server.createUser({ name: 'Olive', email: 'owner@example.com' });
    const member = await server.createUser({ name: 'Miles', email: 'member@example.com' });
    const viewer = await server.createUser({ name: 'Vera', email: 'viewer@example.com' });
    const outsider = await server.createUser({ name: 'Otto', email: 'outsider@example.com' });
    server.access.grant('alpha', owner.id, 'owner', adminId);
    server.access.grant('alpha', member.id, 'member', adminId);
    server.access.grant('alpha', viewer.id, 'viewer', adminId);
    const adminCookie = await server.login(TEST_ADMIN.email, TEST_ADMIN.password);
    const bind = (cookie: string): { call: Call } => ({
        call: async (method, path, json) => {
            const result = await server.call(method, path, json, { headers: { cookie } });
            return { status: result.status, body: result.body };
        },
    });
    roles = {
        owner: bind(owner.cookie),
        member: bind(member.cookie),
        viewer: bind(viewer.cookie),
        outsider: bind(outsider.cookie),
        admin: bind(adminCookie),
    };
});

afterEach(() => {
    server.close();
    process.env = savedEnv;
    rmSync(server.dir, { recursive: true, force: true });
});

describe('secrets API', () => {
    test('CRUD stores encrypted values, returns metadata only, validates and records names only', async () => {
        const owner = roles.owner;
        const secret = 'api-super-secret-value-937';
        const created = await owner.call('POST', '/api/projects/alpha/secrets', { name: 'API_KEY', value: secret });
        expect(created.status).toBe(201);
        const createdRaw = JSON.stringify(created.body);
        expect(createdRaw).not.toContain(secret);
        expect(createdRaw).not.toContain('ciphertext');
        expect(createdRaw).not.toContain('"iv"');
        expect(created.body.data).toMatchObject({ project: 'alpha', name: 'API_KEY' });
        expect(created.body.data).not.toHaveProperty('value');

        const listed = await owner.call('GET', '/api/projects/alpha/secrets');
        expect(listed.status).toBe(200);
        expect(listed.body.data).toHaveLength(1);
        expect(listed.body.data[0]).toMatchObject({ name: 'API_KEY' });
        expect(JSON.stringify(listed.body)).not.toContain(secret);

        const second = 'second-api-secret-value';
        const updated = await owner.call('PUT', '/api/projects/alpha/secrets', {
            name: 'API_KEY',
            value: second,
        });
        expect(updated.status).toBe(200);
        expect(JSON.stringify(updated.body)).not.toContain(second);
        const named = await owner.call('PUT', '/api/projects/alpha/secrets/OTHER_KEY', {
            value: 'other-secret-value',
        });
        expect(named.status).toBe(201);
        expect(JSON.stringify(named.body)).not.toContain('other-secret-value');

        expect(await server.application.services.secrets.resolveValues('alpha')).toEqual({
            API_KEY: second,
            OTHER_KEY: 'other-secret-value',
        });
        const stored = server.db.query('SELECT ciphertext, iv FROM secrets').all() as {
            ciphertext: string;
            iv: string;
        }[];
        expect(JSON.stringify(stored)).not.toContain(second);
        expect(JSON.stringify(stored)).not.toContain('other-secret-value');

        const activityRaw = JSON.stringify(server.db.query('SELECT kind, message, data FROM activity').all());
        expect(activityRaw).toContain('secret.created');
        expect(activityRaw).toContain('secret.updated');
        expect(activityRaw).not.toContain(secret);
        expect(activityRaw).not.toContain(second);
        expect(activityRaw).not.toContain('other-secret-value');

        const badName = await owner.call('POST', '/api/projects/alpha/secrets', {
            name: 'bad-name',
            value: 'should-not-leak',
        });
        expect(badName.status).toBe(400);
        expect(badName.body.message).toContain('uppercase');
        expect(JSON.stringify(badName.body)).not.toContain('should-not-leak');
        const reserved = await owner.call('POST', '/api/projects/alpha/secrets', {
            name: 'AKOSO_PROJECT',
            value: 'should-not-leak',
        });
        expect(reserved.status).toBe(400);
        expect(reserved.body.message).toContain('reserved');
        expect(JSON.stringify(reserved.body)).not.toContain('should-not-leak');
        const emptyValue = await owner.call('POST', '/api/projects/alpha/secrets', { name: 'OK_NAME', value: '' });
        expect(emptyValue.status).toBe(400);
        const missing = await owner.call('DELETE', '/api/projects/alpha/secrets/MISSING');
        expect(missing.status).toBe(404);

        const removed = await owner.call('DELETE', '/api/projects/alpha/secrets/API_KEY');
        expect(removed.status).toBe(200);
        expect(removed.body.data).toEqual({ removed: true, name: 'API_KEY' });
        expect(JSON.stringify(removed.body)).not.toContain(second);
        expect((await owner.call('DELETE', '/api/projects/alpha/secrets/API_KEY')).status).toBe(404);
        const after = await owner.call('GET', '/api/projects/alpha/secrets');
        expect(after.body.data.map((item: { name: string }) => item.name)).toEqual(['OTHER_KEY']);
    });

    test('requires settings permission: owner/admin allowed, member/viewer forbidden, hidden project 404', async () => {
        expect(
            (
                await roles.admin.call('POST', '/api/projects/alpha/secrets', {
                    name: 'SEED_KEY',
                    value: 'seed-secret-value',
                })
            ).status
        ).toBe(201);
        for (const name of ['DELETE_OWNER', 'DELETE_ADMIN']) {
            expect(
                (await roles.admin.call('POST', '/api/projects/alpha/secrets', { name, value: `value-${name}` })).status
            ).toBe(201);
        }

        const expected: Record<Role, { allowed: boolean; hidden: boolean }> = {
            owner: { allowed: true, hidden: false },
            admin: { allowed: true, hidden: false },
            member: { allowed: false, hidden: false },
            viewer: { allowed: false, hidden: false },
            outsider: { allowed: false, hidden: true },
        };

        for (const role of Object.keys(expected) as Role[]) {
            const rule = expected[role];
            const wantAllowed = rule.allowed ? 201 : rule.hidden ? 404 : 403;
            const wantRead = rule.allowed ? 200 : rule.hidden ? 404 : 403;

            const listed = await roles[role].call('GET', '/api/projects/alpha/secrets');
            expect(listed.status).toBe(wantRead);
            expect(JSON.stringify(listed.body)).not.toContain('seed-secret-value');

            const value = `value-for-${role}`;
            const created = await roles[role].call('POST', '/api/projects/alpha/secrets', {
                name: `KEY_${role.toUpperCase()}`,
                value,
            });
            expect(created.status).toBe(wantAllowed);
            expect(JSON.stringify(created.body)).not.toContain(value);

            const named = await roles[role].call('PUT', `/api/projects/alpha/secrets/NAMED_${role.toUpperCase()}`, {
                value,
            });
            expect(named.status).toBe(wantAllowed);

            const removeName = role === 'owner' ? 'DELETE_OWNER' : role === 'admin' ? 'DELETE_ADMIN' : 'SEED_KEY';
            const removed = await roles[role].call('DELETE', `/api/projects/alpha/secrets/${removeName}`);
            expect(removed.status).toBe(rule.allowed ? 200 : rule.hidden ? 404 : 403);

            const hidden = await roles[role].call('GET', '/api/projects/beta/secrets');
            expect(hidden.status).toBe(role === 'admin' ? 200 : 404);
        }

        // The seed survives forbidden delete attempts and can be removed by an owner/admin.
        const left = await roles.admin.call('GET', '/api/projects/alpha/secrets');
        expect(left.body.data.some((item: { name: string }) => item.name === 'SEED_KEY')).toBe(true);
        expect((await roles.admin.call('DELETE', '/api/projects/alpha/secrets/SEED_KEY')).status).toBe(200);
    });
});
