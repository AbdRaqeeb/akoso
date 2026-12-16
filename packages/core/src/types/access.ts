/** Workspace and per-project access: roles, rules, members, users and provisioning. */

export const PROJECT_ROLES = ['owner', 'member', 'viewer'] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];

export const ACCESS_ACTIONS = [
    'view',
    'run',
    'edit_issue',
    'move',
    'comment',
    'approve',
    'manage_members',
    'settings',
    'remove',
] as const;
export type AccessAction = (typeof ACCESS_ACTIONS)[number];

/** The single rules table: what each project role may do. */
export const ROLE_ACTIONS: Record<ProjectRole, readonly AccessAction[]> = {
    owner: ACCESS_ACTIONS,
    member: ['view', 'run', 'edit_issue', 'move', 'comment', 'approve'],
    viewer: ['view'],
};

export const INSTANCE_ADMIN_ROLE = 'admin';

/** A signed-in user; better-auth's User fits this shape. */
export interface AccessUser {
    id: string;
    name?: string | null;
    email?: string | null;
    role?: string | null;
}

export interface AccessUserRow {
    id: string;
    name: string;
    email: string;
    role: string | null;
}

export interface Workspace {
    id: string;
    name: string;
    slug: string;
    createdAt: string;
}

export interface ProjectMember {
    project: string;
    userId: string;
    role: ProjectRole;
    addedBy: string | null;
    createdAt: string;
    name?: string | null;
    email?: string | null;
}

export interface NewProjectMember {
    project: string;
    userId: string;
    role: ProjectRole;
    addedBy?: string | null;
}

export interface ProjectSummary {
    name: string;
    workspaceId: string | null;
}

export interface CreateWorkspaceInput {
    id: string;
    name: string;
    slug: string;
    ownerId: string;
}

export interface AccessRepository {
    projectExists(project: string): boolean;
    projectWorkspaceId(project: string): string | null;
    allProjects(): ProjectSummary[];
    projectsWithoutWorkspace(): ProjectSummary[];
    setProjectWorkspace(project: string, workspaceId: string): void;
    visibleProjects(userId: string): string[];

    getMemberRole(project: string, userId: string): ProjectRole | null;
    getMember(project: string, userId: string): ProjectMember | null;
    listMembers(project: string): ProjectMember[];
    addMember(input: NewProjectMember): ProjectMember;
    updateMemberRole(project: string, userId: string, role: ProjectRole): ProjectMember | null;
    removeMember(project: string, userId: string): boolean;

    userCount(): number;
    getUser(id: string): AccessUserRow | null;
    getUserByEmail(email: string): AccessUserRow | null;
    listUsers(): AccessUserRow[];

    listWorkspaces(): Workspace[];
    findWorkspaceForUser(userId: string): Workspace | null;
    getWorkspaceBySlug(slug: string): Workspace | null;
    createWorkspace(input: CreateWorkspaceInput): Workspace;
    addWorkspaceMember(workspaceId: string, userId: string, role?: string): void;
}

export interface AccessService {
    can(user: AccessUser, project: string, action: AccessAction): boolean;
    visibleProjects(user: AccessUser): string[];
    assertCan(user: AccessUser, project: string, action: AccessAction): void;

    members(project: string): ProjectMember[];
    member(project: string, userId: string): ProjectMember | null;
    addMember(project: string, userId: string, role: ProjectRole, addedBy?: string | null): ProjectMember;
    grant(project: string, emailOrUserId: string, role: ProjectRole, addedBy?: string | null): ProjectMember;
    updateMemberRole(project: string, userId: string, role: ProjectRole): ProjectMember;
    revoke(project: string, userId: string): boolean;
    assignProjectOwner(project: string, userId: string, addedBy?: string | null): ProjectMember;

    ensureDefaultWorkspace(admin: AccessUser): Workspace;
    users(): AccessUserRow[];
    user(id: string): AccessUserRow | null;
    userByEmail(email: string): AccessUserRow | null;
}
