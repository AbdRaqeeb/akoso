import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Run } from '@akoso/core';
import type { Context } from 'hono';
import { bad, serverErrorResponse, successResponse } from '../lib/response';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { currentUser } from './context';

const RUN_FILES = new Set(['brief.md', 'verify.md', 'diff.patch', 'notes.md']);

export function runsHttpService(server: Server) {
    function registerRunRoutes(router: Router) {
        router.get('/runs', list);
        router.get('/runs/:id', get);
        router.get('/runs/:id/events', events);
        router.get('/runs/:id/files/:name', file);
    }

    function byId(id: string): Run | undefined {
        const n = Number(id);
        return Number.isInteger(n) ? server.services.run.get(n) : undefined;
    }

    function accessibleRun(context: Context): Run {
        const run = byId(context.req.param('id') ?? '');
        if (!run) throw bad(`no run ${context.req.param('id') ?? ''}`, HttpStatusCode.NotFound);
        server.access.assertCan(currentUser(context), run.project, 'view');
        return run;
    }

    function list(context: Context) {
        try {
            const q = context.req.query();
            const limit = q.limit === undefined ? undefined : Number(q.limit);
            if (limit !== undefined && (!Number.isInteger(limit) || limit < 1))
                throw bad('limit must be a positive integer');
            const user = currentUser(context);
            let data: Run[];
            if (q.project) {
                server.access.assertCan(user, q.project, 'view');
                data = server.services.run.list({ project: q.project, task: q.task, limit });
            } else {
                const visible = server.access.visibleProjects(user);
                data = server.services.run.list({ projects: visible, task: q.task, limit });
            }
            return successResponse(context, HttpStatusCode.Ok, 'Runs listed', data);
        } catch (error) {
            return serverErrorResponse(context, '[RunsHttpService][List]', error);
        }
    }

    function get(context: Context) {
        try {
            const run = accessibleRun(context);
            const data = { ...run, events: run.artifactDir ? server.services.run.readEvents(run.artifactDir, 0) : [] };
            return successResponse(context, HttpStatusCode.Ok, 'Run found', data);
        } catch (error) {
            return serverErrorResponse(context, '[RunsHttpService][Get]', error);
        }
    }

    function events(context: Context) {
        try {
            const run = accessibleRun(context);
            const afterRaw = context.req.query('after');
            const after = afterRaw === undefined ? 0 : Number(afterRaw);
            if (!Number.isInteger(after) || after < 0) throw bad('after must be a non-negative integer');
            const data = run.artifactDir ? server.services.run.readEvents(run.artifactDir, after) : [];
            return successResponse(context, HttpStatusCode.Ok, 'Events read', data);
        } catch (error) {
            return serverErrorResponse(context, '[RunsHttpService][Events]', error);
        }
    }

    function file(context: Context) {
        try {
            const run = accessibleRun(context);
            const name = context.req.param('name') ?? '';
            if (!RUN_FILES.has(name)) throw bad(`file not allowed: ${name}`, HttpStatusCode.NotFound);
            if (!run.artifactDir) throw bad(`no ${name}`, HttpStatusCode.NotFound);
            const path = join(run.artifactDir, name);
            if (!existsSync(path)) throw bad(`no ${name}`, HttpStatusCode.NotFound);
            const body = readFileSync(path, 'utf8');
            return new Response(body, {
                status: HttpStatusCode.Ok,
                headers: {
                    'content-type': name.endsWith('.md') ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8',
                },
            });
        } catch (error) {
            return serverErrorResponse(context, '[RunsHttpService][File]', error);
        }
    }

    return { registerRunRoutes };
}
