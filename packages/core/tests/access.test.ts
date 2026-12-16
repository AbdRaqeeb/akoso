import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { currentVersion, MIGRATIONS, openDb, SCHEMA_VERSION } from '@akoso/db';
import { isAppError, nowIso } from '@akoso/shared';
import {
    ACCESS_ACTIONS,
    type AccessAction,
    assignProjectOwner,
    createRepositories,
    ensureDefaultWorkspace,
    isInstanceAdmin,
    newAccessService,
    type ProjectRole,
    roleCan,
} from '../src';

let dir: string;
let db: ReturnType<typeof openDb>;

const admin = { id: 'u-admin', name: 'Ada', email: 'ada@example.com', role: 'admin' };
const owner = { id: 'u-owner', name: 'Olive', email: 'owner@example.com', role: 'user' };
const member = { id: 'u-member', name: 'Miles', email: 'member@example.com', role: 'user' };
const viewer = { id: 'u-viewer', name: 'Vera', email: 'viewer@example.com', role: 'user' };
const outsider = { id: 'u-out', name: 'Otto', email: 'out@example.com', role: 'user' };

function addUser(user: { id: string; name: string; email: string; role?: string | null }): void {
    const now = nowIso();
    db.run(
        `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, role)
         VALUES (?, ?, ?, 0, ?, ?, ?)`,
        [user.id, user.name, user.email, now, now, user.role ?? 'user']
    );
}

function addProject(name: string): void {
    const now = nowIso();
    db.run('INSERT INTO projects (name, path, created_at, updated_at) VALUES (?, ?, ?, ?)', [
        name,
        `/tmp/${name}`,
        now,
        now,
    ]);
}

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'akoso-access-'));
    db = openDb(join(dir, 'test.db'));
});
afterEach(() => {
    db.close(true);
    rmSync(dir, { recursive: true, force: true });
});

describe('access role matrix', () => {
    test('one table covers every action for owner, member, viewer, non-member and instance admin', () => {
        const repo = createRepositories(db);
        const access = newAccessService(repo);
        for (const user of [admin, owner, member, viewer, outsider]) addUser(user);
        addProject('alpha');
        addProject('beta');
        for (const [user, role] of [
            [owner, 'owner'],
            [member, 'member'],
            [viewer, 'viewer'],
        ] as const) {
            repo.access.addMember({ project: 'alpha', userId: user.id, role, addedBy: admin.id });
        }

        const expected: Record<Exclude<ProjectRole, 'owner'> | 'nonmember', Record<AccessAction, boolean>> = {
            member: {
                view: true,
                run: true,
                edit_issue: true,
                move: true,
                comment: true,
                approve: true,
                manage_members: false,
                settings: false,
                remove: false,
            },
            viewer: {
                view: true,
                run: false,
                edit_issue: false,
                move: false,
                comment: false,
                approve: false,
                manage_members: false,
                settings: false,
                remove: false,
            },
            nonmember: Object.fromEntries(ACCESS_ACTIONS.map((a) => [a, false])) as Record<AccessAction, boolean>,
        };

        for (const action of ACCESS_ACTIONS) {
            expect(access.can(owner, 'alpha', action)).toBe(true);
            expect(roleCan('owner', action)).toBe(true);
            for (const user of [member, viewer, outsider]) {
                const role = user === member ? 'member' : user === viewer ? 'viewer' : 'nonmember';
                expect(access.can(user, 'alpha', action)).toBe(expected[role][action]);
            }
            expect(access.can(admin, 'alpha', action)).toBe(true);
            expect(access.can(admin, 'beta', action)).toBe(true);
        }

        expect(access.visibleProjects(owner)).toEqual(['alpha']);
        expect(access.visibleProjects(member)).toEqual(['alpha']);
        expect(access.visibleProjects(viewer)).toEqual(['alpha']);
        expect(access.visibleProjects(outsider)).toEqual([]);
        expect(access.visibleProjects(admin)).toEqual(['alpha', 'beta']);
        expect(isInstanceAdmin({ role: 'user,admin' })).toBe(true);
        expect(isInstanceAdmin({ role: 'user' })).toBe(false);
    });

    test('assertCan maps non-members and unknown projects to not-found and denied actions to forbidden', () => {
        const repo = createRepositories(db);
        const access = newAccessService(repo);
        for (const user of [admin, owner, member, viewer, outsider]) addUser(user);
        addProject('alpha');
        for (const [user, role] of [
            [owner, 'owner'],
            [member, 'member'],
            [viewer, 'viewer'],
        ] as const) {
            repo.access.addMember({ project: 'alpha', userId: user.id, role });
        }
        expect(() => access.assertCan(owner, 'alpha', 'remove')).not.toThrow();
        expect(() => access.assertCan(admin, 'alpha', 'settings')).not.toThrow();
        for (const action of ['manage_members', 'settings', 'remove'] as const) {
            try {
                access.assertCan(member, 'alpha', action);
                throw new Error('expected forbidden');
            } catch (error) {
                expect(isAppError(error, 'access/forbidden')).toBe(true);
            }
        }
        try {
            access.assertCan(outsider, 'alpha', 'view');
            throw new Error('expected not-found');
        } catch (error) {
            expect(isAppError(error, 'access/not-found')).toBe(true);
        }
        try {
            access.assertCan(viewer, 'alpha', 'run');
            throw new Error('expected forbidden');
        } catch (error) {
            expect(isAppError(error, 'access/forbidden')).toBe(true);
        }
        try {
            access.assertCan(admin, 'ghost', 'view');
            throw new Error('expected not-found');
        } catch (error) {
            expect(isAppError(error, 'access/not-found')).toBe(true);
        }
    });
});

describe('project members repository', () => {
    test('add, read, list, update role and remove', () => {
        const repo = createRepositories(db);
        for (const user of [admin, owner, viewer]) addUser(user);
        addProject('alpha');
        const added = repo.access.addMember({ project: 'alpha', userId: owner.id, role: 'member', addedBy: admin.id });
        expect(added).toMatchObject({
            project: 'alpha',
            userId: owner.id,
            role: 'member',
            addedBy: admin.id,
            name: owner.name,
            email: owner.email,
        });
        expect(repo.access.getMemberRole('alpha', owner.id)).toBe('member');
        expect(repo.access.getMember('alpha', owner.id)?.role).toBe('member');
        const again = repo.access.addMember({ project: 'alpha', userId: owner.id, role: 'owner', addedBy: admin.id });
        expect(again.role).toBe('owner');
        repo.access.addMember({ project: 'alpha', userId: viewer.id, role: 'viewer' });
        expect(repo.access.listMembers('alpha').map((m) => m.userId)).toEqual([owner.id, viewer.id]);
        expect(repo.access.updateMemberRole('alpha', viewer.id, 'member')?.role).toBe('member');
        expect(repo.access.updateMemberRole('alpha', 'nope', 'member')).toBeNull();
        expect(repo.access.removeMember('alpha', viewer.id)).toBe(true);
        expect(repo.access.removeMember('alpha', viewer.id)).toBe(false);
        expect(repo.access.getMember('alpha', viewer.id)).toBeNull();

        const access = newAccessService(repo);
        const granted = access.grant('alpha', 'viewer@example.com', 'viewer', admin.id);
        expect(granted.userId).toBe(viewer.id);
        expect(access.updateMemberRole('alpha', viewer.id, 'member').role).toBe('member');
        expect(access.revoke('alpha', viewer.id)).toBe(true);
    });
});

describe('workspace provisioning', () => {
    test('creates the admin default workspace, assigns existing projects and makes the admin owner', () => {
        const repo = createRepositories(db);
        const access = newAccessService(repo);
        addUser(admin);
        addProject('alpha');
        addProject('beta');

        const workspace = access.ensureDefaultWorkspace(admin);
        expect(workspace.name).toBe("Ada's workspace");
        expect(repo.access.findWorkspaceForUser(admin.id)?.id).toBe(workspace.id);
        for (const project of ['alpha', 'beta']) {
            expect(repo.access.projectWorkspaceId(project)).toBe(workspace.id);
            expect(repo.access.getMemberRole(project, admin.id)).toBe('owner');
        }
        expect(access.ensureDefaultWorkspace(admin).id).toBe(workspace.id);
        expect(repo.access.listWorkspaces()).toHaveLength(1);

        addProject('gamma');
        expect(repo.access.projectWorkspaceId('gamma')).toBeNull();
        const again = ensureDefaultWorkspace(repo, admin);
        expect(again.id).toBe(workspace.id);
        expect(repo.access.projectWorkspaceId('gamma')).toBe(workspace.id);
        expect(repo.access.getMemberRole('gamma', admin.id)).toBe('owner');

        addUser(owner);
        const owned = assignProjectOwner(repo, 'alpha', owner.id, admin.id);
        expect(owned.role).toBe('owner');
        expect(repo.access.getMemberRole('alpha', owner.id)).toBe('owner');
    });

    test('projects registered by a user can be owned with assignProjectOwner', () => {
        const repo = createRepositories(db);
        const access = newAccessService(repo);
        addUser(admin);
        addUser(owner);
        addProject('delta');
        const workspace = access.ensureDefaultWorkspace(admin);
        expect(repo.access.projectWorkspaceId('delta')).toBe(workspace.id);
        const owned = access.assignProjectOwner('delta', owner.id, owner.id);
        expect(owned.role).toBe('owner');
        expect(access.can(owner, 'delta', 'remove')).toBe(true);
    });
});

describe('migration on a pre-T9b database', () => {
    test('keeps projects, issues and runs, then lands them in the default workspace with the admin as owner', () => {
        const path = join(dir, 'legacy.db');
        const now = nowIso();
        const raw = new Database(path, { create: true });
        raw.run('CREATE TABLE schema_version (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
        for (const migration of MIGRATIONS.filter((m) => m.version <= 2)) {
            raw.run(migration.sql);
            raw.run('INSERT INTO schema_version (version, applied_at) VALUES (?, ?)', [migration.version, now]);
        }
        raw.run(
            "INSERT INTO projects (name, path, mode, created_at, updated_at) VALUES ('legacy', '/repo', 'managed', ?, ?)",
            [now, now]
        );
        raw.run(
            "INSERT INTO issues (project, key, title, status, created_at, updated_at) VALUES ('legacy', 'T-1', 'Old task', 'todo', ?, ?)",
            [now, now]
        );
        raw.run(
            "INSERT INTO runs (project, task, state, started_at, updated_at) VALUES ('legacy', 'T-1', 'merged', ?, ?)",
            [now, now]
        );
        raw.close(true);

        const migrated = openDb(path);
        try {
            expect(currentVersion(migrated)).toBe(SCHEMA_VERSION);
            expect(migrated.query('SELECT COUNT(*) AS n FROM projects').get()).toEqual({ n: 1 });
            expect(migrated.query('SELECT COUNT(*) AS n FROM issues').get()).toEqual({ n: 1 });
            expect(migrated.query('SELECT COUNT(*) AS n FROM runs').get()).toEqual({ n: 1 });
            expect(migrated.query('SELECT workspace_id FROM projects').get()).toEqual({ workspace_id: null });

            addUserFor(migrated, admin);
            const repo = createRepositories(migrated);
            const workspace = ensureDefaultWorkspace(repo, admin);
            expect(workspace.name).toBe("Ada's workspace");
            expect(migrated.query('SELECT workspace_id FROM projects').get()).toEqual({ workspace_id: workspace.id });
            expect(migrated.query('SELECT role FROM project_members WHERE project = ?').get('legacy')).toEqual({
                role: 'owner',
            });
            expect(migrated.query('SELECT key, title FROM issues').get()).toEqual({ key: 'T-1', title: 'Old task' });
            expect(migrated.query('SELECT task, state FROM runs').get()).toEqual({ task: 'T-1', state: 'merged' });
        } finally {
            migrated.close(true);
        }
    });
});

function addUserFor(
    database: ReturnType<typeof openDb>,
    user: { id: string; name: string; email: string; role?: string | null }
): void {
    const now = nowIso();
    database.run(
        `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, role)
         VALUES (?, ?, ?, 0, ?, ?, ?)`,
        [user.id, user.name, user.email, now, now, user.role ?? 'user']
    );
}

describe('attribution', () => {
    test('records the user on issues, comments, runs and activity', () => {
        addUser(admin);
        addUser(owner);
        addProject('alpha');
        const repo = createRepositories(db);
        const issue = repo.issue.create({ project: 'alpha', title: 'Task' }, admin.id);
        expect(issue).toMatchObject({ createdBy: admin.id, updatedBy: admin.id });
        const updated = repo.issue.update('alpha', issue.key, { status: 'in_review' }, owner.id);
        expect(updated).toMatchObject({ status: 'in_review', updatedBy: owner.id });
        const comment = repo.comment.create(issue.id, {
            author: admin.name,
            authorUserId: admin.id,
            authorKind: 'human',
            body: 'Looks good',
        });
        expect(comment).toMatchObject({ author: 'Ada', authorKind: 'human', authorUserId: admin.id });
        const run = repo.run.create({ project: 'alpha', task: issue.key, state: 'queued', createdBy: admin.id });
        expect(run.createdBy).toBe(admin.id);
        const activity = repo.activity.create({ project: 'alpha', kind: 'note', actor: owner.id, message: 'moved' });
        expect(activity.actor).toBe(owner.id);
        const approval = db.run(
            "INSERT INTO approvals (project, kind, subject, decided_by, created_at) VALUES ('alpha', 'merge', 'T-1', ?, ?)",
            [owner.id, nowIso()]
        );
        expect(approval.changes).toBe(1);
    });
});
