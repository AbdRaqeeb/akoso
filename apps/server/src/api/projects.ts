import { existsSync } from 'node:fs';
import { listProjects, unregisterProject } from '@akoso/config';
import type { Context } from 'hono';
import { serverErrorResponse, successResponse } from '../lib/response';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { currentUser } from './context';

export function projectsHttpService(server: Server) {
    function registerProjectRoutes(router: Router) {
        router.get('/projects', list);
        router.delete('/projects/:project', remove);
    }

    function list(context: Context) {
        try {
            const user = currentUser(context);
            const visible = new Set(server.access.visibleProjects(user));
            const data = listProjects(server.db)
                .filter((p) => visible.has(p.name))
                .map((p) => ({
                    name: p.name,
                    path: p.path,
                    mode: p.mode,
                    portfolioId: p.portfolio_id,
                    exists: existsSync(p.path),
                    counts: server.services.issue.counts(p.name),
                }));
            return successResponse(context, HttpStatusCode.Ok, 'Projects listed', data);
        } catch (error) {
            return serverErrorResponse(context, '[ProjectsHttpService][List]', error);
        }
    }

    function remove(context: Context) {
        try {
            const user = currentUser(context);
            const name = context.req.param('project') ?? '';
            server.access.assertCan(user, name, 'remove');
            const removed = unregisterProject(server.db, name);
            if (!removed) throw new Error(`could not remove project ${name}`);
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Project removed', { removed: true });
        } catch (error) {
            return serverErrorResponse(context, '[ProjectsHttpService][Remove]', error);
        }
    }

    return { registerProjectRoutes };
}
