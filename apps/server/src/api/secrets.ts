/** Project secrets HTTP routes (T32): names/metadata only, values never returned. Settings permission required. */

import { appError } from '@akoso/shared';
import type { Context } from 'hono';
import { errorResponse, serverErrorResponse, successResponse } from '../lib/response';
import { secretSetSchema, secretValueSchema } from '../lib/validations';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { actorId, currentUser } from './context';

export function secretsHttpService(server: Server) {
    function registerSecretRoutes(router: Router) {
        router.get('/projects/:project/secrets', list);
        router.post('/projects/:project/secrets', create);
        router.put('/projects/:project/secrets', upsert);
        router.put('/projects/:project/secrets/:name', upsertNamed);
        router.delete('/projects/:project/secrets/:name', remove);
    }

    function projectFor(context: Context): string {
        const project = context.req.param('project') ?? '';
        server.access.assertCan(currentUser(context), project, 'settings');
        return project;
    }

    async function body(context: Context): Promise<unknown> {
        try {
            return await context.req.json();
        } catch {
            throw appError('secret/invalid', 'the request body must be JSON');
        }
    }

    function list(context: Context) {
        try {
            const project = projectFor(context);
            const data = server.services.secrets.list(project);
            return successResponse(context, HttpStatusCode.Ok, 'Secrets listed', data);
        } catch (error) {
            return serverErrorResponse(context, '[SecretsHttpService][List]', error);
        }
    }

    async function save(context: Context, rawName: string, value: string) {
        const project = projectFor(context);
        const service = server.services.secrets;
        const existed = service.get(project, rawName) !== undefined;
        const actor = actorId(server, context);
        const saved = await service.set({ project, name: rawName, value, actor });
        server.repo.activity.create({
            project,
            actor,
            kind: existed ? 'secret.updated' : 'secret.created',
            message: `${existed ? 'updated' : 'stored'} secret ${saved.name}`,
            data: { name: saved.name },
        });
        server.feed.check(true);
        return successResponse(
            context,
            existed ? HttpStatusCode.Ok : HttpStatusCode.Created,
            existed ? 'Secret updated' : 'Secret stored',
            saved
        );
    }

    async function create(context: Context) {
        try {
            projectFor(context);
            const parsed = secretSetSchema.safeParse(await body(context));
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid secret'
                );
            }
            return await save(context, parsed.data.name, parsed.data.value);
        } catch (error) {
            return serverErrorResponse(context, '[SecretsHttpService][Create]', error);
        }
    }

    async function upsert(context: Context) {
        try {
            projectFor(context);
            const parsed = secretSetSchema.safeParse(await body(context));
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid secret'
                );
            }
            return await save(context, parsed.data.name, parsed.data.value);
        } catch (error) {
            return serverErrorResponse(context, '[SecretsHttpService][Upsert]', error);
        }
    }

    async function upsertNamed(context: Context) {
        try {
            projectFor(context);
            const parsed = secretValueSchema.safeParse(await body(context));
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid secret'
                );
            }
            return await save(context, context.req.param('name') ?? '', parsed.data.value);
        } catch (error) {
            return serverErrorResponse(context, '[SecretsHttpService][UpsertNamed]', error);
        }
    }

    function remove(context: Context) {
        try {
            const project = projectFor(context);
            const name = (context.req.param('name') ?? '').trim();
            const removed = server.services.secrets.remove(project, name);
            if (!removed) throw appError('secret/not-found', `no secret ${name} in ${project}`);
            server.repo.activity.create({
                project,
                actor: actorId(server, context),
                kind: 'secret.removed',
                message: `removed secret ${name}`,
                data: { name },
            });
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Secret removed', { removed: true, name });
        } catch (error) {
            return serverErrorResponse(context, '[SecretsHttpService][Remove]', error);
        }
    }

    return { registerSecretRoutes };
}
