/** Access service: the one permission check, plus workspace and member provisioning. */

import { randomBytes } from 'node:crypto';
import { appError } from '@akoso/shared';
import type { AccessAction, AccessService, AccessUser, ProjectMember, ProjectRole, Workspace } from '../types/access';
import { INSTANCE_ADMIN_ROLE, ROLE_ACTIONS } from '../types/access';
import type { Repository } from '../types/repository';

/** Better-auth may store several comma-separated roles; "admin" is the instance role. */
export function isInstanceAdmin(user: Pick<AccessUser, 'role'>): boolean {
    return String(user.role ?? '')
        .split(',')
        .map((role) => role.trim())
        .includes(INSTANCE_ADMIN_ROLE);
}

export function roleCan(role: ProjectRole, action: AccessAction): boolean {
    return ROLE_ACTIONS[role].includes(action);
}

function slugify(value: string): string {
    const slug = value
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
    return slug || 'workspace';
}

function uniqueSlug(repo: Repository['access'], name: string): string {
    const base = slugify(name);
    if (!repo.getWorkspaceBySlug(base)) return base;
    for (let n = 2; ; n++) {
        const candidate = `${base}-${n}`;
        if (!repo.getWorkspaceBySlug(candidate)) return candidate;
    }
}

export function newAccessService(repo: Pick<Repository, 'access'>): AccessService {
    const access = repo.access;

    function requireProject(project: string): void {
        if (!access.projectExists(project)) throw appError('access/not-found', `no project ${project}`);
    }

    function requireUser(userId: string): void {
        if (!access.getUser(userId)) throw appError('user/not-found', `no user ${userId}`);
    }

    function can(user: AccessUser, project: string, action: AccessAction): boolean {
        if (isInstanceAdmin(user)) return access.projectExists(project);
        const role = access.getMemberRole(project, user.id);
        return role !== null && roleCan(role, action);
    }

    function visibleProjects(user: AccessUser): string[] {
        if (isInstanceAdmin(user)) return access.allProjects().map((p) => p.name);
        return access.visibleProjects(user.id);
    }

    function assertCan(user: AccessUser, project: string, action: AccessAction): void {
        if (!access.projectExists(project)) throw appError('access/not-found', `no project ${project}`);
        if (isInstanceAdmin(user)) return;
        const role = access.getMemberRole(project, user.id);
        // A non-member must not learn that the project exists.
        if (!role) throw appError('access/not-found', `no project ${project}`);
        if (!roleCan(role, action)) {
            throw appError('access/forbidden', `you do not have permission to ${action} ${project}`);
        }
    }

    function members(project: string): ProjectMember[] {
        requireProject(project);
        return access.listMembers(project);
    }

    function member(project: string, userId: string): ProjectMember | null {
        requireProject(project);
        return access.getMember(project, userId);
    }

    function addMember(project: string, userId: string, role: ProjectRole, addedBy?: string | null): ProjectMember {
        requireProject(project);
        requireUser(userId);
        return access.addMember({ project, userId, role, addedBy: addedBy ?? null });
    }

    function grant(project: string, emailOrUserId: string, role: ProjectRole, addedBy?: string | null): ProjectMember {
        requireProject(project);
        const key = emailOrUserId.trim();
        const user = access.getUser(key) ?? access.getUserByEmail(key);
        if (!user) throw appError('user/not-found', `no user ${key}; invite them first`);
        return addMember(project, user.id, role, addedBy);
    }

    function updateMemberRole(project: string, userId: string, role: ProjectRole): ProjectMember {
        requireProject(project);
        const updated = access.updateMemberRole(project, userId, role);
        if (!updated) throw appError('access/not-found', `no member ${userId} in ${project}`);
        return updated;
    }

    function revoke(project: string, userId: string): boolean {
        requireProject(project);
        return access.removeMember(project, userId);
    }

    function assignProjectOwner(project: string, userId: string, addedBy?: string | null): ProjectMember {
        return addMember(project, userId, 'owner', addedBy);
    }

    function ensureDefaultWorkspace(admin: AccessUser): Workspace {
        if (!access.getUser(admin.id)) throw appError('user/not-found', `no user ${admin.id}`);
        let workspace = access.findWorkspaceForUser(admin.id);
        if (!workspace) {
            const existing = access.listWorkspaces()[0];
            if (existing) {
                access.addWorkspaceMember(existing.id, admin.id, 'owner');
                workspace = existing;
            } else {
                const label = admin.name?.trim() || admin.email?.trim() || 'Admin';
                const name = `${label}'s workspace`;
                workspace = access.createWorkspace({
                    id: randomBytes(16).toString('hex'),
                    name,
                    slug: uniqueSlug(access, name),
                    ownerId: admin.id,
                });
            }
        }
        for (const project of access.projectsWithoutWorkspace()) {
            access.setProjectWorkspace(project.name, workspace.id);
            const existing = access.getMember(project.name, admin.id);
            if (!existing) {
                access.addMember({ project: project.name, userId: admin.id, role: 'owner', addedBy: admin.id });
            } else if (existing.role !== 'owner') {
                access.updateMemberRole(project.name, admin.id, 'owner');
            }
        }
        return workspace;
    }

    return {
        can,
        visibleProjects,
        assertCan,
        members,
        member,
        addMember,
        grant,
        updateMemberRole,
        revoke,
        assignProjectOwner,
        ensureDefaultWorkspace,
        users: () => access.listUsers(),
        user: (id) => access.getUser(id),
        userByEmail: (email) => access.getUserByEmail(email),
    };
}

/** Provision the default workspace and adopt projects with no workspace yet. */
export function ensureDefaultWorkspace(repo: Pick<Repository, 'access'>, admin: AccessUser): Workspace {
    return newAccessService(repo).ensureDefaultWorkspace(admin);
}

/** Make `userId` an owner of `project` (used when a user registers a project). */
export function assignProjectOwner(
    repo: Pick<Repository, 'access'>,
    project: string,
    userId: string,
    addedBy?: string | null
): ProjectMember {
    return newAccessService(repo).assignProjectOwner(project, userId, addedBy);
}

export { INSTANCE_ADMIN_ROLE };
