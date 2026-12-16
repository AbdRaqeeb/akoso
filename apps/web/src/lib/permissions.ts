/** Client-side mirror of the server's project role table. The server still enforces every rule. */

import type { ProjectMember, ProjectRole, User } from './types';

export const PROJECT_ROLES: readonly ProjectRole[] = ['owner', 'member', 'viewer'];

export type ProjectAction =
    'view' | 'run' | 'edit_issue' | 'move' | 'comment' | 'approve' | 'manage_members' | 'settings' | 'remove';

const ROLE_ACTIONS: Record<ProjectRole, readonly ProjectAction[]> = {
    owner: ['view', 'run', 'edit_issue', 'move', 'comment', 'approve', 'manage_members', 'settings', 'remove'],
    member: ['view', 'run', 'edit_issue', 'move', 'comment', 'approve'],
    viewer: ['view'],
};

/** better-auth can store comma-separated instance roles; "admin" is the instance admin. */
export function isInstanceAdmin(user: Pick<User, 'role'> | null | undefined): boolean {
    return String(user?.role ?? '')
        .split(',')
        .map((role) => role.trim())
        .includes('admin');
}

export function roleFor(
    members: Pick<ProjectMember, 'userId' | 'role'>[] | undefined,
    userId: string | undefined
): ProjectRole | null {
    if (!members || !userId) return null;
    return members.find((member) => member.userId === userId)?.role ?? null;
}

/** Whether a user with this project role may do the action. Instance admins may do everything. */
export function canProject(
    role: ProjectRole | null | undefined,
    action: ProjectAction,
    instanceAdmin = false
): boolean {
    if (instanceAdmin) return true;
    if (!role) return false;
    return ROLE_ACTIONS[role].includes(action);
}

/** Only allow same-origin paths as a post-login destination. */
export function safeNext(next: string | undefined | null): string {
    return next?.startsWith('/') && !next.startsWith('//') ? next : '/';
}
