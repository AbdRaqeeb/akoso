import { existsSync } from 'node:fs';
import type { Context } from 'hono';
import { listProjects } from '@alakoso/config';
import { Issues } from '@alakoso/core';
import { errorResponse, serverErrorResponse, successResponse } from '../lib/response';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';

export function projectsHttpService(server: Server) {
    function registerProjectRoutes(router: Router) {
        router.get('/projects', list);
    }

    function list(context: Context) {
        try {
            const issues = new Issues(server.db, server.bus);
            const data = listProjects(server.db).map((p) => ({
                name: p.name,
                path: p.path,
                mode: p.mode,
                exists: existsSync(p.path),
                counts: issues.counts(p.name),
            }));
            return successResponse(context, HttpStatusCode.Ok, 'Projects listed', data);
        } catch (error) {
            return serverErrorResponse(context, '[ProjectsHttpService][List]', error);
        }
    }

    return { registerProjectRoutes };
}
