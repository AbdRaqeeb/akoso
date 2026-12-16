/** Cost HTTP routes: totals, grouped breakdowns and monthly series. */

import type { Context } from 'hono';
import { errorResponse, serverErrorResponse, successResponse } from '../lib/response';
import { costQuerySchema } from '../lib/validations';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { currentUser } from './context';

export function costsHttpService(server: Server) {
    function registerCostRoutes(router: Router) {
        router.get('/costs', list);
    }

    function list(context: Context) {
        try {
            const parsed = costQuerySchema.safeParse(context.req.query());
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid query'
                );
            }
            const query = parsed.data;
            const user = currentUser(context);
            let projects: string[];
            if (query.project) {
                server.access.assertCan(user, query.project, 'view');
                projects = [query.project];
            } else {
                projects = server.access.visibleProjects(user);
            }
            const report = server.services.cost.report(
                { projects, from: query.from, to: query.to },
                query.by ?? 'agent'
            );
            return successResponse(context, HttpStatusCode.Ok, 'Costs summarised', report);
        } catch (error) {
            return serverErrorResponse(context, '[CostsHttpService][List]', error);
        }
    }

    return { registerCostRoutes };
}
