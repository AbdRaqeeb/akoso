/** Goals HTTP routes: mission/project goal tree, CRUD and visibility filtering. */

import { type AccessUser, type Goal, isInstanceAdmin } from '@akoso/core';
import { appError } from '@akoso/shared';
import type { Context } from 'hono';
import { bad, errorResponse, serverErrorResponse, successResponse } from '../lib/response';
import { goalCreateSchema, goalPatchSchema } from '../lib/validations';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { actorId, currentUser } from './context';

export function goalsHttpService(server: Server) {
    function registerGoalRoutes(router: Router) {
        router.get('/goals', list);
        router.post('/goals', create);
        router.get('/goals/:id', get);
        router.patch('/goals/:id', patch);
        router.delete('/goals/:id', remove);
    }

    function service() {
        return server.services.goals;
    }

    function idOf(context: Context): number {
        const value = Number(context.req.param('id'));
        if (!Number.isInteger(value) || value <= 0) {
            throw bad('goal id must be a positive number', HttpStatusCode.NotFound);
        }
        return value;
    }

    async function body<T>(context: Context): Promise<T> {
        try {
            return (await context.req.json()) as T;
        } catch {
            throw bad('the request body must be JSON');
        }
    }

    /** Mission edits are admin-only; project goal edits need edit_issue on the project. */
    function assertCanEdit(user: AccessUser, goal: Goal): void {
        if (goal.project === null) {
            if (!isInstanceAdmin(user)) {
                throw appError('access/forbidden', 'only an instance admin can change the mission');
            }
            return;
        }
        server.access.assertCan(user, goal.project, 'edit_issue');
    }

    function record(goal: Goal, actor: string | null, kind: string, message: string): void {
        server.repo.activity.create({
            project: goal.project,
            actor,
            kind,
            message,
        });
    }

    function list(context: Context) {
        try {
            const user = currentUser(context);
            const visible = server.access.visibleProjects(user);
            const tree = service().tree(visible);
            return successResponse(context, HttpStatusCode.Ok, 'Goals listed', tree);
        } catch (error) {
            return serverErrorResponse(context, '[GoalsHttpService][List]', error);
        }
    }

    async function create(context: Context) {
        try {
            const user = currentUser(context);
            const parsed = goalCreateSchema.safeParse(await body<unknown>(context));
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid body'
                );
            }
            const input = parsed.data;
            const project = input.project ?? null;
            if (project === null) {
                if (!isInstanceAdmin(user)) {
                    throw appError('access/forbidden', 'only an instance admin can create the mission');
                }
            } else {
                server.access.assertCan(user, project, 'edit_issue');
            }
            const actor = actorId(server, context);
            const goal = service().create(
                {
                    title: input.title,
                    body: input.body,
                    project,
                    parentId: input.parentId,
                    status: input.status,
                    ownerAgent: input.ownerAgent,
                },
                actor ?? undefined
            );
            record(goal, actor, 'goal.created', `created goal ${goal.id}: ${goal.title}`);
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Created, 'Goal created', goal);
        } catch (error) {
            return serverErrorResponse(context, '[GoalsHttpService][Create]', error);
        }
    }

    function get(context: Context) {
        try {
            const user = currentUser(context);
            const id = idOf(context);
            const goal = service().require(id);
            if (goal.project !== null) server.access.assertCan(user, goal.project, 'view');
            const visible = server.access.visibleProjects(user);
            const detail = service().detail(id, visible);
            return successResponse(context, HttpStatusCode.Ok, 'Goal found', detail);
        } catch (error) {
            return serverErrorResponse(context, '[GoalsHttpService][Get]', error);
        }
    }

    async function patch(context: Context) {
        try {
            const user = currentUser(context);
            const id = idOf(context);
            const before = service().require(id);
            assertCanEdit(user, before);
            const parsed = goalPatchSchema.safeParse(await body<unknown>(context));
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid body'
                );
            }
            const actor = actorId(server, context);
            const updated = service().update(id, parsed.data, actor ?? undefined);
            record(updated, actor, 'goal.updated', `updated goal ${updated.id}: ${updated.title}`);
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Goal updated', updated);
        } catch (error) {
            return serverErrorResponse(context, '[GoalsHttpService][Patch]', error);
        }
    }

    function remove(context: Context) {
        try {
            const user = currentUser(context);
            const id = idOf(context);
            const before = service().require(id);
            assertCanEdit(user, before);
            const actor = actorId(server, context);
            service().delete(id);
            record(before, actor, 'goal.deleted', `deleted goal ${before.id}: ${before.title}`);
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Goal deleted', { removed: true });
        } catch (error) {
            return serverErrorResponse(context, '[GoalsHttpService][Delete]', error);
        }
    }

    return { registerGoalRoutes };
}
