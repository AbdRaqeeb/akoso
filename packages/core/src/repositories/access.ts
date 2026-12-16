/** Access SQL: workspace/project membership, users and better-auth organization rows. */

import { randomBytes } from 'node:crypto';
import { type Database, writeTx } from '@akoso/db';
import { nowIso } from '@akoso/shared';
import type {
    AccessRepository,
    AccessUserRow,
    CreateWorkspaceInput,
    NewProjectMember,
    ProjectMember,
    ProjectRole,
    ProjectSummary,
    Workspace,
} from '../types/access';

interface MemberRow {
    project: string;
    user_id: string;
    role: ProjectRole;
    added_by: string | null;
    created_at: string;
    user_name: string | null;
    user_email: string | null;
}

interface WorkspaceRow {
    id: string;
    name: string;
    slug: string;
    createdAt: string;
}

const toMember = (row: MemberRow): ProjectMember => ({
    project: row.project,
    userId: row.user_id,
    role: row.role,
    addedBy: row.added_by,
    createdAt: row.created_at,
    name: row.user_name,
    email: row.user_email,
});

const toWorkspace = (row: WorkspaceRow): Workspace => ({
    id: row.id,
    name: row.name,
    slug: row.slug,
    createdAt: row.createdAt,
});

const MEMBER_SELECT = `
    SELECT pm.project, pm.user_id, pm.role, pm.added_by, pm.created_at,
           u.name AS user_name, u.email AS user_email
    FROM project_members pm
    LEFT JOIN "user" u ON u.id = pm.user_id`;

export function newAccessRepository({ DB }: { DB: Database }): AccessRepository {
    const db = DB;

    function projectExists(project: string): boolean {
        return Boolean(db.query('SELECT 1 AS hit FROM projects WHERE name = ?').get(project));
    }

    function projectWorkspaceId(project: string): string | null {
        const row = db.query('SELECT workspace_id FROM projects WHERE name = ?').get(project) as {
            workspace_id: string | null;
        } | null;
        return row?.workspace_id ?? null;
    }

    function allProjects(): ProjectSummary[] {
        const rows = db.query('SELECT name, workspace_id FROM projects ORDER BY name').all() as {
            name: string;
            workspace_id: string | null;
        }[];
        return rows.map((r) => ({ name: r.name, workspaceId: r.workspace_id }));
    }

    function projectsWithoutWorkspace(): ProjectSummary[] {
        const rows = db
            .query('SELECT name, workspace_id FROM projects WHERE workspace_id IS NULL ORDER BY name')
            .all() as { name: string; workspace_id: string | null }[];
        return rows.map((r) => ({ name: r.name, workspaceId: r.workspace_id }));
    }

    function setProjectWorkspace(project: string, workspaceId: string): void {
        db.run('UPDATE projects SET workspace_id = ?, updated_at = ? WHERE name = ?', [workspaceId, nowIso(), project]);
    }

    function visibleProjects(userId: string): string[] {
        const rows = db
            .query(
                `SELECT p.name FROM projects p
                 JOIN project_members pm ON pm.project = p.name
                 WHERE pm.user_id = ?
                 ORDER BY p.name`
            )
            .all(userId) as { name: string }[];
        return rows.map((r) => r.name);
    }

    function getMemberRole(project: string, userId: string): ProjectRole | null {
        const row = db
            .query('SELECT role FROM project_members WHERE project = ? AND user_id = ?')
            .get(project, userId) as { role: ProjectRole } | null;
        return row?.role ?? null;
    }

    function getMember(project: string, userId: string): ProjectMember | null {
        const row = db
            .query(`${MEMBER_SELECT} WHERE pm.project = ? AND pm.user_id = ?`)
            .get(project, userId) as MemberRow | null;
        return row ? toMember(row) : null;
    }

    function listMembers(project: string): ProjectMember[] {
        const rows = db
            .query(`${MEMBER_SELECT} WHERE pm.project = ? ORDER BY pm.created_at, pm.user_id`)
            .all(project) as MemberRow[];
        return rows.map(toMember);
    }

    function addMember(input: NewProjectMember): ProjectMember {
        db.run(
            `INSERT INTO project_members (project, user_id, role, added_by, created_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(project, user_id) DO UPDATE SET
                role = excluded.role,
                added_by = excluded.added_by`,
            [input.project, input.userId, input.role, input.addedBy ?? null, nowIso()]
        );
        return getMember(input.project, input.userId) as ProjectMember;
    }

    function updateMemberRole(project: string, userId: string, role: ProjectRole): ProjectMember | null {
        const result = db.run('UPDATE project_members SET role = ? WHERE project = ? AND user_id = ?', [
            role,
            project,
            userId,
        ]);
        return result.changes > 0 ? getMember(project, userId) : null;
    }

    function removeMember(project: string, userId: string): boolean {
        return db.run('DELETE FROM project_members WHERE project = ? AND user_id = ?', [project, userId]).changes > 0;
    }

    function userCount(): number {
        const row = db.query('SELECT COUNT(*) AS n FROM "user"').get() as { n: number };
        return row.n;
    }

    function getUser(id: string): AccessUserRow | null {
        const row = db.query('SELECT id, name, email, role FROM "user" WHERE id = ?').get(id) as AccessUserRow | null;
        return row ?? null;
    }

    function getUserByEmail(email: string): AccessUserRow | null {
        const row = db
            .query('SELECT id, name, email, role FROM "user" WHERE lower(email) = lower(?)')
            .get(email.trim()) as AccessUserRow | null;
        return row ?? null;
    }

    function listUsers(): AccessUserRow[] {
        return db.query('SELECT id, name, email, role FROM "user" ORDER BY name, email, id').all() as AccessUserRow[];
    }

    function listWorkspaces(): Workspace[] {
        const rows = db
            .query('SELECT id, name, slug, createdAt FROM organization ORDER BY createdAt, name')
            .all() as WorkspaceRow[];
        return rows.map(toWorkspace);
    }

    function findWorkspaceForUser(userId: string): Workspace | null {
        const row = db
            .query(
                `SELECT o.id, o.name, o.slug, o.createdAt
                 FROM organization o
                 JOIN member m ON m.organizationId = o.id
                 WHERE m.userId = ?
                 ORDER BY CASE m.role WHEN 'owner' THEN 0 ELSE 1 END, o.createdAt
                 LIMIT 1`
            )
            .get(userId) as WorkspaceRow | null;
        return row ? toWorkspace(row) : null;
    }

    function getWorkspaceBySlug(slug: string): Workspace | null {
        const row = db
            .query('SELECT id, name, slug, createdAt FROM organization WHERE slug = ?')
            .get(slug) as WorkspaceRow | null;
        return row ? toWorkspace(row) : null;
    }

    function createWorkspace(input: CreateWorkspaceInput): Workspace {
        const createdAt = nowIso();
        const memberId = randomBytes(16).toString('hex');
        writeTx(db, () => {
            db.run('INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)', [
                input.id,
                input.name,
                input.slug,
                createdAt,
            ]);
            db.run('INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)', [
                memberId,
                input.id,
                input.ownerId,
                'owner',
                createdAt,
            ]);
        });
        return { id: input.id, name: input.name, slug: input.slug, createdAt };
    }

    function addWorkspaceMember(workspaceId: string, userId: string, role = 'member'): void {
        const existing = db
            .query('SELECT 1 AS hit FROM member WHERE "organizationId" = ? AND "userId" = ?')
            .get(workspaceId, userId);
        if (existing) return;
        const memberId = randomBytes(16).toString('hex');
        db.run('INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)', [
            memberId,
            workspaceId,
            userId,
            role,
            nowIso(),
        ]);
    }

    return {
        projectExists,
        projectWorkspaceId,
        allProjects,
        projectsWithoutWorkspace,
        setProjectWorkspace,
        visibleProjects,
        getMemberRole,
        getMember,
        listMembers,
        addMember,
        updateMemberRole,
        removeMember,
        userCount,
        getUser,
        getUserByEmail,
        listUsers,
        listWorkspaces,
        findWorkspaceForUser,
        getWorkspaceBySlug,
        createWorkspace,
        addWorkspaceMember,
    };
}
