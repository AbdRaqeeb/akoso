/** External agent sessions running outside Akoso: read-only list and transcript detail. */

import type { Context } from 'hono';
import { serverErrorResponse, successResponse } from '../lib/response';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { currentUser } from './context';

export function sessionsHttpService(server: Server) {
    function registerSessionRoutes(router: Router) {
        router.get('/sessions', list);
        router.get('/sessions/:id', detail);
    }

    async function list(context: Context) {
        try {
            const user = currentUser(context);
            const project = context.req.query('project');
            if (project) server.access.assertCan(user, project, 'view');
            const data = await server.services.sessions.list(user, project ? { project } : {});
            return successResponse(context, HttpStatusCode.Ok, 'Sessions listed', data);
        } catch (error) {
            return serverErrorResponse(context, '[SessionsHttpService][List]', error);
        }
    }

    async function detail(context: Context) {
        try {
            const user = currentUser(context);
            const id = context.req.param('id') ?? '';
            const data = await server.services.sessions.detail(user, id);
            return successResponse(context, HttpStatusCode.Ok, 'Session found', data);
        } catch (error) {
            return serverErrorResponse(context, '[SessionsHttpService][Detail]', error);
        }
    }

    return { registerSessionRoutes };
}
