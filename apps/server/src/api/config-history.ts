/**
 * Config history HTTP routes (T28): list snapshots for a project (or all
 * visible projects for the signed-in user), show one entry and roll one back.
 * Project history needs `settings`; global settings entries are admin-only;
 * hidden projects return 404.
 */

import { type ConfigHistoryEntry, isInstanceAdmin } from '@akoso/core';
import { appError } from '@akoso/shared';
import type { Context } from 'hono';
import { bad, errorResponse, serverErrorResponse, successResponse } from '../lib/response';
import { configHistoryQuerySchema } from '../lib/validations';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { currentUser, displayName } from './context';

export function configHistoryHttpService(server: Server) {
    function registerConfigHistoryRoutes(router: Router) {
        router.get('/config/history', list);
        router.get('/config/history/:id', get);
        router.post('/config/history/:id/rollback', rollback);
    }

    function idOf(context: Context): number {
        const value = Number(context.req.param('id'));
        if (!Number.isInteger(value) || value <= 0) {
            throw bad('config history id must be a positive number', HttpStatusCode.NotFound);
        }
        return value;
    }

    function accessible(context: Context, entry: ConfigHistoryEntry): void {
        const user = currentUser(context);
        if (entry.project === null) {
            if (!isInstanceAdmin(user)) {
                throw appError('access/forbidden', 'only an instance admin can access global config history');
            }
            return;
        }
        server.access.assertCan(user, entry.project, 'settings');
    }

    function list(context: Context) {
        try {
            const user = currentUser(context);
            const parsed = configHistoryQuerySchema.safeParse(context.req.query());
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid query'
                );
            }
            const query = parsed.data;
            const limit = query.limit ?? 100;
            if (query.project) {
                server.access.assertCan(user, query.project, 'settings');
                const entries = server.repo.configHistory.list({
                    project: query.project,
                    ...(query.target ? { target: query.target } : {}),
                    limit,
                });
                return successResponse(context, HttpStatusCode.Ok, 'Config history listed', entries);
            }
            if (isInstanceAdmin(user)) {
                const entries = server.repo.configHistory.list({
                    ...(query.target ? { target: query.target } : {}),
                    includeGlobal: true,
                    limit,
                });
                return successResponse(context, HttpStatusCode.Ok, 'Config history listed', entries);
            }
            const projects = server.access
                .visibleProjects(user)
                .filter((project) => server.access.can(user, project, 'settings'));
            const entries = server.repo.configHistory.list({
                projects,
                includeGlobal: false,
                ...(query.target ? { target: query.target } : {}),
                limit,
            });
            return successResponse(context, HttpStatusCode.Ok, 'Config history listed', entries);
        } catch (error) {
            return serverErrorResponse(context, '[ConfigHistoryHttpService][List]', error);
        }
    }

    function get(context: Context) {
        try {
            const entry = server.repo.configHistory.require(idOf(context));
            accessible(context, entry);
            return successResponse(context, HttpStatusCode.Ok, 'Config history entry found', entry);
        } catch (error) {
            return serverErrorResponse(context, '[ConfigHistoryHttpService][Get]', error);
        }
    }

    function rollback(context: Context) {
        try {
            const id = idOf(context);
            const entry = server.repo.configHistory.require(id);
            accessible(context, entry);
            const who = displayName(currentUser(context));
            const result = server.services.configHistory.rollback(id, who);
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Config rolled back', result);
        } catch (error) {
            return serverErrorResponse(context, '[ConfigHistoryHttpService][Rollback]', error);
        }
    }

    return { registerConfigHistoryRoutes };
}
