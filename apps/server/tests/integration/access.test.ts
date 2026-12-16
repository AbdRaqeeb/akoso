import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { nowIso } from '@akoso/shared';
import { newTestServer, TEST_ADMIN } from '../utils/server';

type Role = 'owner' | 'member' | 'viewer' | 'nonmember' | 'admin';
const ROLES: Role[] = ['owner', 'member', 'viewer', 'nonmember', 'admin'];

let server: Awaited<ReturnType<typeof newTestServer>>;
let adminId: string;
let agent: Record<Role, { call: (method: string, path: string, json?: unknown) => Promise<{ status: number }> }>;
let candidateEmail: string;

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
    server = await newTestServer();
    const admin = server.authAdmin.users().find((u) => u.email === TEST_ADMIN.email);
    adminId = admin?.id ?? '';
    addProject('alpha');
    addProject('beta');

    const owner = await server.createUser({ name: 'Olive', email: 'owner@example.com' });
    const member = await server.createUser({ name: 'Miles', email: 'member@example.com' });
    const viewer = await server.createUser({ name: 'Vera', email: 'viewer@example.com' });
    const outsider = await server.createUser({ name: 'Otto', email: 'outsider@example.com' });
    const candidate = await server.createUser({ name: 'Cara', email: 'candidate@example.com' });
    candidateEmail = candidate.email;
    server.access.grant('alpha', owner.id, 'owner', adminId);
    server.access.grant('alpha', member.id, 'member', adminId);
    server.access.grant('alpha', viewer.id, 'viewer', adminId);

    const adminCookie = await server.login(TEST_ADMIN.email, TEST_ADMIN.password);
    const bind = (cookie: string) => ({
        call: (method: string, path: string, json?: unknown) =>
            server.call(method, path, json, { headers: { cookie } }),
    });
    agent = {
        owner: bind(owner.cookie),
        member: bind(member.cookie),
        viewer: bind(viewer.cookie),
        nonmember: bind(outsider.cookie),
        admin: bind(adminCookie),
    };
    await server.call('POST', '/api/projects/alpha/issues', { title: 'Task one' });
});

afterEach(() => {
    server.close();
    rmSync(server.dir, { recursive: true, force: true });
});

interface MatrixRow {
    action: string;
    expected: Record<Role, number>;
    call: (role: Role) => Promise<{ status: number }>;
}

describe('role matrix on real server routes', () => {
    test('one table covers every action across owner, member, viewer, non-member and instance admin', async () => {
        const allowAll: Record<Role, number> = { owner: 200, member: 200, viewer: 200, nonmember: 404, admin: 200 };
        const canEdit: Record<Role, number> = { owner: 201, member: 201, viewer: 403, nonmember: 404, admin: 201 };

        // Fresh projects for the remove action so each role's check has its own target.
        for (const role of ['owner', 'member', 'viewer', 'nonmember', 'admin'] as const) {
            addProject(`rm-${role}`);
        }
        const ownerId = server.authAdmin.users().find((u) => u.email === 'owner@example.com')?.id ?? '';
        const memberId = server.authAdmin.users().find((u) => u.email === 'member@example.com')?.id ?? '';
        const viewerId = server.authAdmin.users().find((u) => u.email === 'viewer@example.com')?.id ?? '';
        server.access.grant('rm-owner', ownerId, 'owner', adminId);
        server.access.grant('rm-member', memberId, 'member', adminId);
        server.access.grant('rm-viewer', viewerId, 'viewer', adminId);

        const rows: MatrixRow[] = [
            {
                action: 'view',
                expected: allowAll,
                call: (role) => agent[role].call('GET', '/api/projects/alpha/issues/T-1'),
            },
            {
                action: 'edit_issue',
                expected: canEdit,
                call: (role) => agent[role].call('POST', '/api/projects/alpha/issues', { title: `From ${role}` }),
            },
            {
                action: 'move',
                expected: { owner: 200, member: 200, viewer: 403, nonmember: 404, admin: 200 },
                call: (role) => agent[role].call('PATCH', '/api/projects/alpha/issues/T-1', { status: 'in_review' }),
            },
            {
                action: 'comment',
                expected: { owner: 201, member: 201, viewer: 403, nonmember: 404, admin: 201 },
                call: (role) => agent[role].call('POST', '/api/projects/alpha/issues/T-1/comments', { body: 'hello' }),
            },
            {
                action: 'run',
                expected: { owner: 202, member: 202, viewer: 403, nonmember: 404, admin: 202 },
                call: (role) => agent[role].call('POST', '/api/projects/alpha/issues/T-1/run', { action: 'clean' }),
            },
            {
                action: 'manage_members',
                expected: { owner: 201, member: 403, viewer: 403, nonmember: 404, admin: 201 },
                call: (role) =>
                    agent[role].call('POST', '/api/projects/alpha/members', {
                        email: candidateEmail,
                        role: 'viewer',
                    }),
            },
            {
                action: 'settings',
                expected: { owner: 200, member: 403, viewer: 403, nonmember: 404, admin: 200 },
                call: (role) => agent[role].call('GET', '/api/settings?project=alpha'),
            },
            {
                action: 'remove',
                expected: { owner: 200, member: 403, viewer: 403, nonmember: 404, admin: 200 },
                call: (role) => agent[role].call('DELETE', `/api/projects/rm-${role}`),
            },
        ];

        for (const row of rows) {
            for (const role of ROLES) {
                const result = await row.call(role);
                expect({ action: row.action, role, status: result.status }).toEqual({
                    action: row.action,
                    role,
                    status: row.expected[role],
                });
            }
        }
    });
});

describe('project isolation and list filtering', () => {
    test('a non-member gets 404 on project routes and sees only their own projects in every list', async () => {
        const beta = await server.createUser({
            name: 'Bea',
            email: 'bea@example.com',
            project: { name: 'beta', role: 'viewer' },
        });
        const loner = await server.createUser({ name: 'Lou', email: 'lou@example.com' });
        await server.call('POST', '/api/projects/beta/issues', { title: 'Beta task' });
        const run = server.repo.run.create({
            project: 'alpha',
            task: 'T-1',
            state: 'merged',
            artifactDir: server.dir,
        });
        const betaRun = server.repo.run.create({ project: 'beta', task: 'T-1', state: 'passed' });
        const call = (cookie: string) => (method: string, path: string, json?: unknown) =>
            server.call(method, path, json, {
                headers: { cookie },
            });

        const asBea = call(beta.cookie);
        for (const [method, path, json] of [
            ['GET', '/api/projects/alpha/issues'],
            ['GET', '/api/projects/alpha/issues/T-1'],
            ['POST', '/api/projects/alpha/issues', { title: 'nope' }],
            ['PATCH', '/api/projects/alpha/issues/T-1', { title: 'nope' }],
            ['POST', '/api/projects/alpha/issues/T-1/comments', { body: 'nope' }],
            ['POST', '/api/projects/alpha/issues/T-1/run', { action: 'clean' }],
            ['GET', '/api/issues?project=alpha'],
            ['GET', '/api/runs?project=alpha'],
            ['GET', `/api/runs/${run.id}`],
            ['GET', `/api/runs/${run.id}/events`],
            ['GET', `/api/runs/${run.id}/files/brief.md`],
            ['GET', '/api/activity?project=alpha'],
            ['GET', '/api/projects/alpha/members'],
            ['GET', '/api/settings?project=alpha'],
            ['GET', '/api/git?project=alpha'],
            ['DELETE', '/api/projects/alpha'],
        ] as const) {
            const res = await asBea(method as string, path as string, json as unknown);
            expect({ path, status: res.status }).toEqual({ path, status: 404 });
        }

        const projects = await asBea('GET', '/api/projects');
        expect(projects.body.data.map((p: { name: string }) => p.name)).toEqual(['beta']);
        const issues = await asBea('GET', '/api/issues');
        expect(issues.body.data.map((i: { title: string }) => i.title)).toEqual(['Beta task']);
        const runs = await asBea('GET', '/api/runs');
        expect(runs.body.data.map((r: { id: number }) => r.id)).toEqual([betaRun.id]);
        const activity = await asBea('GET', '/api/activity');
        expect(activity.body.data.events.map((e: { project: string }) => e.project)).toEqual(['beta']);

        // A signed-in user with no projects sees empty lists, never all rows.
        const asLou = call(loner.cookie);
        expect((await asLou('GET', '/api/projects')).body.data).toEqual([]);
        expect((await asLou('GET', '/api/issues')).body.data).toEqual([]);
        expect((await asLou('GET', '/api/runs')).body.data).toEqual([]);
        expect((await asLou('GET', '/api/activity')).body.data.events).toEqual([]);
    });
});
