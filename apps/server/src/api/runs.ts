import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from 'hono';
import { type Run, readEvents, Runs } from '@alakoso/core';
import { errorResponse, serverErrorResponse, successResponse, bad } from '../lib/response';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';

const RUN_FILES = new Set(['brief.md', 'verify.md', 'diff.patch', 'notes.md']);

export function runsHttpService(server: Server) {
    function registerRunRoutes(router: Router) {
        router.get('/runs', list);
        router.get('/runs/:id', get);
        router.get('/runs/:id/events', events);
        router.get('/runs/:id/files/:name', file);
    }

    function repo(): Runs {
        return new Runs(server.db);
    }

    function byId(id: string): Run | undefined {
        const n = Number(id);
        return Number.isInteger(n) ? repo().get(n) : undefined;
    }

    function list(context: Context) {
        try {
            const q = context.req.query();
            if (q.project && !q.project && q.task) throw bad('project is required with task');
            const limit = q.limit === undefined ? undefined : Number(q.limit);
            if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) throw bad('limit must be a positive integer');
            const data = repo().list({ project: q.project, task: q.task, limit });
            return successResponse(context, HttpStatusCode.Ok, 'Runs listed', data);
        } catch (error) {
            return serverErrorResponse(context, '[RunsHttpService][List]', error);
        }
    }

    function get(context: Context) {
        try {
            const run = byId(context.req.param('id'));
            if (!run) throw bad(`no run ${context.req.param('id')}`, HttpStatusCode.NotFound);
            const data = { ...run, events: run.artifactDir ? readEvents(run.artifactDir, 0) : [] };
            return successResponse(context, HttpStatusCode.Ok, 'Run found', data);
        } catch (error) {
            return serverErrorResponse(context, '[RunsHttpService][Get]', error);
        }
    }

    function events(context: Context) {
        try {
            const run = byId(context.req.param('id'));
            if (!run) throw bad(`no run ${context.req.param('id')}`, HttpStatusCode.NotFound);
            const afterRaw = context.req.query('after');
            const after = afterRaw === undefined ? 0 : Number(afterRaw);
            if (!Number.isInteger(after) || after < 0) throw bad('after must be a non-negative integer');
            const data = run.artifactDir ? readEvents(run.artifactDir, after) : [];
            return successResponse(context, HttpStatusCode.Ok, 'Events read', data);
        } catch (error) {
            return serverErrorResponse(context, '[RunsHttpService][Events]', error);
        }
    }

    function file(context: Context) {
        try {
            const run = byId(context.req.param('id'));
            if (!run) throw bad(`no run ${context.req.param('id')}`, HttpStatusCode.NotFound);
            const name = context.req.param('name');
            if (!RUN_FILES.has(name)) throw bad(`file not allowed: ${name}`, HttpStatusCode.NotFound);
            if (!run.artifactDir) throw bad(`no ${name}`, HttpStatusCode.NotFound);
            const path = join(run.artifactDir, name);
            if (!existsSync(path)) throw bad(`no ${name}`, HttpStatusCode.NotFound);
            const body = readFileSync(path, 'utf8');
            return new Response(body, {
                status: HttpStatusCode.Ok,
                headers: { 'content-type': name.endsWith('.md') ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8' },
            });
        } catch (error) {
            return serverErrorResponse(context, '[RunsHttpService][File]', error);
        }
    }

    return { registerRunRoutes };
}
