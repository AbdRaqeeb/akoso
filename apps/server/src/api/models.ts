/** Runner model discovery: the same per-runner list aroom's `/api/models` returned. */

import type { Context } from 'hono';
import { serverErrorResponse, successResponse } from '../lib/response';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';

export function modelsHttpService(server: Server) {
    function registerModelRoutes(router: Router) {
        router.get('/models', list);
    }

    async function list(context: Context) {
        try {
            const data: Record<string, { id: string; label?: string }[]> = {};
            for (const [id, runner] of server.registry.runners) {
                data[id] = runner.listModels ? await runner.listModels() : [];
            }
            return successResponse(context, HttpStatusCode.Ok, 'Models listed', data);
        } catch (error) {
            return serverErrorResponse(context, '[ModelsHttpService][List]', error);
        }
    }

    return { registerModelRoutes };
}
