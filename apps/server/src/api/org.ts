/** Org chart HTTP route (T34): visible agents by manager with status and current task. */

import type { Context } from 'hono';
import { errorResponse, serverErrorResponse, successResponse } from '../lib/response';
import { orgQuerySchema } from '../lib/validations';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { currentUser } from './context';

export function orgHttpService(server: Server) {
    function registerOrgRoutes(router: Router) {
        router.get('/org', chart);
    }

    function chart(context: Context) {
        try {
            const user = currentUser(context);
            const parsed = orgQuerySchema.safeParse(context.req.query());
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid org query'
                );
            }
            const data = server.services.org.chart(user, {
                ...(parsed.data.project ? { project: parsed.data.project } : {}),
                ...(parsed.data.portfolio ? { portfolio: parsed.data.portfolio } : {}),
            });
            return successResponse(context, HttpStatusCode.Ok, 'Org chart loaded', data);
        } catch (error) {
            return serverErrorResponse(context, '[OrgHttpService][Chart]', error);
        }
    }

    return { registerOrgRoutes };
}
