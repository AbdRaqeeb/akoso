/** Project membership HTTP routes (the Members tab). */

import { PROJECT_ROLES, type ProjectMember, type ProjectRole } from '@akoso/core';
import { appError } from '@akoso/shared';
import type { Context } from 'hono';
import { serverErrorResponse, successResponse } from '../lib/response';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { actorId, currentUser } from './context';

function asRole(value: unknown): ProjectRole {
    if (typeof value === 'string' && (PROJECT_ROLES as readonly string[]).includes(value)) {
        return value as ProjectRole;
    }
    throw appError('auth/invalid', `role must be one of: ${PROJECT_ROLES.join(', ')}`);
}

async function body<T>(context: Context): Promise<T> {
    try {
        return (await context.req.json()) as T;
    } catch {
        throw appError('auth/invalid', 'the request body must be JSON');
    }
}

export function membersHttpService(server: Server) {
    function registerMemberRoutes(router: Router) {
        router.get('/projects/:project/members', list);
        router.post('/projects/:project/members', add);
        router.patch('/projects/:project/members/:userId', update);
        router.delete('/projects/:project/members/:userId', remove);
    }

    function list(context: Context) {
        try {
            const user = currentUser(context);
            const project = context.req.param('project') ?? '';
            server.access.assertCan(user, project, 'view');
            const members = server.access.members(project);
            return successResponse(context, HttpStatusCode.Ok, 'Members listed', members);
        } catch (error) {
            return serverErrorResponse(context, '[MembersHttpService][List]', error);
        }
    }

    async function add(context: Context) {
        try {
            const user = currentUser(context);
            const project = context.req.param('project') ?? '';
            server.access.assertCan(user, project, 'manage_members');
            const input = await body<{ email?: unknown; userId?: unknown; role?: unknown }>(context);
            const role = asRole(input.role);
            const actor = actorId(server, context);
            let member: ProjectMember;
            if (typeof input.userId === 'string' && input.userId) {
                member = server.access.addMember(project, input.userId, role, actor);
            } else if (typeof input.email === 'string' && input.email.trim()) {
                member = server.access.grant(project, input.email, role, actor);
            } else {
                throw appError('auth/invalid', 'email or userId is required');
            }
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Created, 'Member added', member);
        } catch (error) {
            return serverErrorResponse(context, '[MembersHttpService][Add]', error);
        }
    }

    async function update(context: Context) {
        try {
            const user = currentUser(context);
            const project = context.req.param('project') ?? '';
            server.access.assertCan(user, project, 'manage_members');
            const input = await body<{ role?: unknown }>(context);
            const member = server.access.updateMemberRole(
                project,
                context.req.param('userId') ?? '',
                asRole(input.role)
            );
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Member updated', member);
        } catch (error) {
            return serverErrorResponse(context, '[MembersHttpService][Update]', error);
        }
    }

    function remove(context: Context) {
        try {
            const user = currentUser(context);
            const project = context.req.param('project') ?? '';
            server.access.assertCan(user, project, 'manage_members');
            const removed = server.access.revoke(project, context.req.param('userId') ?? '');
            if (!removed) throw appError('access/not-found', `no member in ${project}`);
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Member removed', { removed: true });
        } catch (error) {
            return serverErrorResponse(context, '[MembersHttpService][Remove]', error);
        }
    }

    return { registerMemberRoutes };
}
