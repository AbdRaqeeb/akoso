/** Live preview HTTP routes: status with the log tail, and start/stop/restart. */

import { getProject, loadProject, type ResolvedProject } from '@akoso/config';
import { newPreviewService } from '@akoso/core';
import type { Context } from 'hono';
import { bad, errorResponse, serverErrorResponse, successResponse } from '../lib/response';
import { previewActionSchema } from '../lib/validations';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { actorId, currentUser } from './context';

const DEFAULT_LINES = 300;

export function previewHttpService(server: Server) {
    function registerPreviewRoutes(router: Router) {
        router.get('/projects/:project/preview', get);
        router.post('/projects/:project/preview', action);
    }

    function projectFor(context: Context, permission: 'view' | 'run'): ResolvedProject {
        const name = context.req.param('project') ?? '';
        server.access.assertCan(currentUser(context), name, permission);
        const row = getProject(server.db, name);
        if (!row) throw bad(`unknown project: ${name}`, HttpStatusCode.NotFound);
        return loadProject(row.path);
    }

    function serviceFor(project: ResolvedProject) {
        return newPreviewService({
            previews: server.repo.preview,
            project,
            previewsRoot: server.previewsRoot,
        });
    }

    function linesFor(context: Context): number {
        const raw = context.req.query('lines');
        if (raw === undefined) return DEFAULT_LINES;
        const lines = Number(raw);
        if (!Number.isInteger(lines) || lines < 1) throw bad('lines must be a positive integer');
        return lines;
    }

    async function view(
        context: Context,
        project: ResolvedProject,
        state?: Awaited<ReturnType<ReturnType<typeof serviceFor>['status']>>
    ) {
        const service = serviceFor(project);
        const current = state ?? (await service.status());
        const lines = linesFor(context);
        const tail = await service.tail(lines);
        return {
            ...current,
            logPath: tail.path,
            log: tail.log,
            highlights: tail.highlights,
        };
    }

    async function get(context: Context) {
        try {
            const project = projectFor(context, 'view');
            const data = await view(context, project);
            return successResponse(context, HttpStatusCode.Ok, 'Preview status', data);
        } catch (error) {
            return serverErrorResponse(context, '[PreviewHttpService][Get]', error);
        }
    }

    async function action(context: Context) {
        try {
            const project = projectFor(context, 'run');
            let raw: unknown;
            try {
                raw = await context.req.json();
            } catch {
                throw bad('the request body must be JSON');
            }
            const parsed = previewActionSchema.safeParse(raw);
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid body'
                );
            }
            const service = serviceFor(project);
            const actor = actorId(server, context);
            let state: Awaited<ReturnType<typeof service.start>>;
            let message: string;
            let kind: string;
            let activityMessage: string;
            if (parsed.data.action === 'start') {
                state = await service.start();
                message = 'Preview started';
                kind = 'preview.started';
                activityMessage = `started preview on port ${state.port}`;
            } else if (parsed.data.action === 'stop') {
                state = await service.stop();
                message = 'Preview stopped';
                kind = 'preview.stopped';
                activityMessage = 'stopped preview';
            } else {
                state = await service.restart();
                message = 'Preview restarted';
                kind = 'preview.restarted';
                activityMessage = `restarted preview on port ${state.port}`;
            }
            if (actor) {
                server.repo.activity.create({
                    project: project.project,
                    actor,
                    kind,
                    message: activityMessage,
                    data: { port: state.port, pid: state.pid, running: state.running },
                });
            }
            server.feed.check(true);
            const data = await view(context, project, state);
            return successResponse(context, HttpStatusCode.Ok, message, data);
        } catch (error) {
            return serverErrorResponse(context, '[PreviewHttpService][Action]', error);
        }
    }

    return { registerPreviewRoutes };
}
