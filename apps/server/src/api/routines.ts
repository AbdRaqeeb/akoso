/** Routine HTTP routes: per-project CRUD, manual trigger, and the HMAC webhook. */

import type { Routine, RoutineTriggerResult } from '@akoso/core';
import { logger } from '@akoso/shared';
import type { Context } from 'hono';
import { bad, errorResponse, serverErrorResponse, successResponse } from '../lib/response';
import { GITHUB_SIGNATURE_HEADER, verifyWebhookSignature, WEBHOOK_SIGNATURE_HEADER } from '../lib/signature';
import { routineCreateSchema, routinePatchSchema } from '../lib/validations';
import type { App, Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { actorId, currentUser, displayName } from './context';

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/** Flat issue fields plus nested `issue`/`routine` so both styles read naturally. */
function triggerData(result: RoutineTriggerResult): IssueTriggerData {
    return { ...result.issue, issue: result.issue, routine: result.routine };
}

type IssueTriggerData = RoutineTriggerResult['issue'] & {
    issue: RoutineTriggerResult['issue'];
    routine: Routine;
};

export function routinesHttpService(server: Server) {
    function registerRoutineRoutes(router: Router) {
        router.get('/routines', listAll);
        router.get('/projects/:project/routines', list);
        router.post('/projects/:project/routines', create);
        router.get('/projects/:project/routines/:id', get);
        router.patch('/projects/:project/routines/:id', patch);
        router.delete('/projects/:project/routines/:id', remove);
        router.post('/projects/:project/routines/:id/trigger', trigger);
    }

    function registerWebhookRoutes(app: App) {
        app.post('/hooks/routines/:id', webhook);
    }

    function service() {
        return server.services.routines;
    }

    function projectFor(context: Context, action: 'view' | 'edit_issue'): string {
        const name = context.req.param('project') ?? '';
        server.access.assertCan(currentUser(context), name, action);
        return name;
    }

    function idOf(context: Context): number {
        const raw = context.req.param('id') ?? '';
        const id = Number(raw);
        if (!/^\d+$/.test(raw) || !Number.isInteger(id) || id <= 0) {
            throw bad(`routine id must be a positive number`, HttpStatusCode.NotFound);
        }
        return id;
    }

    function routineInProject(context: Context, project: string): Routine {
        const id = idOf(context);
        const routine = service().get(id);
        if (!routine || routine.project !== project) {
            throw bad(`no routine ${id} in ${project}`, HttpStatusCode.NotFound);
        }
        return routine;
    }

    async function body<T>(context: Context): Promise<T> {
        try {
            return (await context.req.json()) as T;
        } catch {
            throw bad('the request body must be JSON');
        }
    }

    function invalidBody(context: Context, message: string) {
        return errorResponse(context, HttpStatusCode.BadRequest, message);
    }

    function listAll(context: Context) {
        try {
            const user = currentUser(context);
            const visible = server.access.visibleProjects(user);
            const data = service().list({ projects: visible });
            return successResponse(context, HttpStatusCode.Ok, 'Routines listed', data);
        } catch (error) {
            return serverErrorResponse(context, '[RoutinesHttpService][ListAll]', error);
        }
    }

    function list(context: Context) {
        try {
            const project = projectFor(context, 'view');
            const data = service().list({ project });
            return successResponse(context, HttpStatusCode.Ok, 'Routines listed', data);
        } catch (error) {
            return serverErrorResponse(context, '[RoutinesHttpService][List]', error);
        }
    }

    function get(context: Context) {
        try {
            const project = projectFor(context, 'view');
            const routine = routineInProject(context, project);
            return successResponse(context, HttpStatusCode.Ok, 'Routine found', routine);
        } catch (error) {
            return serverErrorResponse(context, '[RoutinesHttpService][Get]', error);
        }
    }

    async function create(context: Context) {
        try {
            const user = currentUser(context);
            const project = projectFor(context, 'edit_issue');
            const parsed = routineCreateSchema.safeParse(await body<unknown>(context));
            if (!parsed.success) {
                return invalidBody(context, parsed.error.issues[0]?.message ?? 'invalid body');
            }
            const input = parsed.data;
            const actor = actorId(server, context) ?? displayName(user);
            const routine = service().create(
                {
                    project,
                    name: input.name,
                    cron: input.cron,
                    issueTemplate: input.issueTemplate,
                    assignee: input.assignee ?? null,
                    enabled: input.enabled,
                },
                actor
            );
            server.repo.activity.create({
                project,
                actor,
                kind: 'routine.created',
                message: `created routine ${routine.name} (#${routine.id})`,
                data: { routineId: routine.id },
            });
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Created, 'Routine created', routine);
        } catch (error) {
            return serverErrorResponse(context, '[RoutinesHttpService][Create]', error);
        }
    }

    async function patch(context: Context) {
        try {
            const user = currentUser(context);
            const project = projectFor(context, 'edit_issue');
            const before = routineInProject(context, project);
            const parsed = routinePatchSchema.safeParse(await body<unknown>(context));
            if (!parsed.success) {
                return invalidBody(context, parsed.error.issues[0]?.message ?? 'invalid body');
            }
            const actor = actorId(server, context) ?? displayName(user);
            const updated = service().update(before.id, parsed.data, actor);
            server.repo.activity.create({
                project,
                actor,
                kind: 'routine.updated',
                message: `updated routine ${updated.name} (#${updated.id})`,
                data: { routineId: updated.id },
            });
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Routine updated', updated);
        } catch (error) {
            return serverErrorResponse(context, '[RoutinesHttpService][Patch]', error);
        }
    }

    function remove(context: Context) {
        try {
            const user = currentUser(context);
            const project = projectFor(context, 'edit_issue');
            const routine = routineInProject(context, project);
            const actor = actorId(server, context) ?? displayName(user);
            service().delete(routine.id);
            server.repo.activity.create({
                project,
                actor,
                kind: 'routine.deleted',
                message: `deleted routine ${routine.name} (#${routine.id})`,
                data: { routineId: routine.id },
            });
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Routine deleted', { removed: true });
        } catch (error) {
            return serverErrorResponse(context, '[RoutinesHttpService][Delete]', error);
        }
    }

    async function trigger(context: Context) {
        try {
            const user = currentUser(context);
            const project = projectFor(context, 'edit_issue');
            const routine = routineInProject(context, project);
            let payload: Record<string, unknown> = {};
            const text = (await context.req.text()).trim();
            if (text) {
                let parsed: unknown;
                try {
                    parsed = JSON.parse(text);
                } catch {
                    throw bad('the request body must be JSON');
                }
                if (!isRecord(parsed)) throw bad('the request body must be a JSON object');
                payload = isRecord(parsed.payload) ? parsed.payload : parsed;
            }
            const actor = actorId(server, context) ?? displayName(user);
            const result = service().trigger(routine.id, { source: 'manual', payload, actor });
            if (!result) throw bad(`routine ${routine.name} is disabled`, HttpStatusCode.Conflict);
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Created, 'Routine triggered', triggerData(result));
        } catch (error) {
            return serverErrorResponse(context, '[RoutinesHttpService][Trigger]', error);
        }
    }

    async function webhook(context: Context) {
        try {
            const rawId = context.req.param('id') ?? '';
            const id = Number(rawId);
            if (!/^\d+$/.test(rawId) || !Number.isInteger(id) || id <= 0) {
                return errorResponse(context, HttpStatusCode.NotFound, `no routine ${rawId}`, null);
            }
            const routine = service().get(id);
            if (!routine?.enabled) {
                return errorResponse(context, HttpStatusCode.NotFound, `no routine ${id}`, null);
            }
            const raw = new Uint8Array(await context.req.arrayBuffer());
            const header =
                context.req.header(WEBHOOK_SIGNATURE_HEADER) ??
                context.req.header(GITHUB_SIGNATURE_HEADER) ??
                context.req.header('x-akoso-signature-256') ??
                context.req.header('x-signature') ??
                '';
            if (!verifyWebhookSignature(routine.webhookSecret, raw, header)) {
                logger.warn(
                    { project: routine.project, routineId: routine.id },
                    '[RoutinesHttpService][Webhook] invalid signature'
                );
                return errorResponse(context, HttpStatusCode.Unauthorized, 'invalid webhook signature', null);
            }
            let payload: Record<string, unknown> = {};
            const text = new TextDecoder().decode(raw).trim();
            if (text) {
                let parsed: unknown;
                try {
                    parsed = JSON.parse(text);
                } catch {
                    return errorResponse(context, HttpStatusCode.BadRequest, 'the request body must be JSON', null);
                }
                if (!isRecord(parsed)) {
                    return errorResponse(
                        context,
                        HttpStatusCode.BadRequest,
                        'webhook body must be a JSON object',
                        null
                    );
                }
                payload = parsed;
            }
            const result = service().trigger(routine.id, { source: 'webhook', payload });
            if (!result) return errorResponse(context, HttpStatusCode.NotFound, `no routine ${id}`, null);
            server.feed.check(true);
            logger.info(
                { project: routine.project, routineId: routine.id, issueKey: result.issue.key },
                '[RoutinesHttpService][Webhook] triggered'
            );
            return successResponse(context, HttpStatusCode.Ok, 'Routine triggered', triggerData(result));
        } catch (error) {
            return serverErrorResponse(context, '[RoutinesHttpService][Webhook]', error);
        }
    }

    return { registerRoutineRoutes, registerWebhookRoutes };
}
