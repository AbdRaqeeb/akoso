/**
 * HTTP API for resolving a task branch's merge conflicts in its worktree:
 * status, start/finish/abort, and reading/resolving individual files.
 */

import { getProject, loadProject, type ResolvedProject } from '@akoso/config';
import {
    type ConflictResolution,
    mergeTask,
    newConflictService,
    newRunRepository,
    type PipelineContext,
    verifyTask,
    worktreeFor,
} from '@akoso/core';
import { branchExists, worktreeExists } from '@akoso/git';
import { logger } from '@akoso/shared';
import type { Context } from 'hono';
import { bad, errorResponse, serverErrorResponse, successResponse } from '../lib/response';
import { conflictActionSchema, conflictFileSchema, conflictFinishSchema } from '../lib/validations';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { actorId, currentUser, projectRunsRoot } from './context';

export function conflictsHttpService(server: Server) {
    const controllers = new Map<string, AbortController>();

    function registerConflictRoutes(router: Router) {
        router.get('/projects/:project/issues/:key/conflicts', status);
        router.post('/projects/:project/issues/:key/conflicts', action);
        router.post('/projects/:project/issues/:key/conflicts/start', start);
        router.post('/projects/:project/issues/:key/conflicts/finish', finish);
        router.post('/projects/:project/issues/:key/conflicts/abort', abort);
        router.get('/projects/:project/issues/:key/conflicts/files/:path{.+}', file);
        router.put('/projects/:project/issues/:key/conflicts/files/:path{.+}', resolve);
    }

    function projectFor(context: Context, action: Parameters<typeof server.access.assertCan>[2]): ResolvedProject {
        const name = context.req.param('project') ?? '';
        server.access.assertCan(currentUser(context), name, action);
        const row = getProject(server.db, name);
        if (!row) throw bad(`unknown project: ${name}`, HttpStatusCode.NotFound);
        return loadProject(row.path);
    }

    function keyOf(context: Context): string {
        return context.req.param('key') ?? '';
    }

    function serviceFor(context: Context, project: ResolvedProject) {
        const actor = actorId(server, context);
        const service = newConflictService({
            db: server.db,
            project,
            runsRoot: projectRunsRoot(server, project.project),
            bus: server.bus,
            actor: actor ?? undefined,
        });
        return { service, actor };
    }

    function activity(
        project: string,
        task: string,
        actor: string | null,
        kind: string,
        message: string,
        data?: Record<string, unknown>
    ): void {
        if (!actor) return;
        server.repo.activity.create({
            project,
            task,
            actor,
            kind,
            message,
            data,
        });
    }

    async function optionalBody(context: Context): Promise<Record<string, unknown>> {
        const text = await context.req.text();
        if (!text.trim()) return {};
        try {
            const parsed = JSON.parse(text) as unknown;
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                throw new Error('not an object');
            }
            return parsed as Record<string, unknown>;
        } catch {
            throw bad('the request body must be JSON');
        }
    }

    function latestRun(project: string, task: string) {
        return newRunRepository({ DB: server.db }).list({ project, task, limit: 1 })[0];
    }

    function prepareReverify(project: ResolvedProject, task: string): void {
        const run = latestRun(project.project, task);
        if (!run) throw bad(`no run for ${task}`);
        if (run.state === 'passed' || run.state === 'built') return;
        const worktree = run.worktree || worktreeFor(project, task);
        const branch = run.branch || '';
        if (!worktree || !worktreeExists(project.repo, worktree) || !branchExists(project.repo, branch)) {
            throw bad(`${task} has no worktree or branch to re-verify`);
        }
        server.db.run('UPDATE runs SET finished_at = NULL WHERE id = ?', [run.id]);
        newRunRepository({ DB: server.db }).update(run.id, {
            state: 'built',
            step: 'awaiting verifier (re-verify)',
            data: {
                error: null,
                error_kind: null,
                issues: null,
                verdict: null,
                gave_up: null,
                gave_up_reason: null,
                gave_up_at: null,
                retry_after: null,
                requeue_count: 0,
            },
        });
    }

    function startBackground(
        context: Context,
        project: ResolvedProject,
        task: string,
        action: 'merge' | 'verify',
        run: (ctx: PipelineContext) => Promise<unknown>
    ): void {
        const actor = actorId(server, context);
        const id = `${project.project}:${task}`;
        const controller = new AbortController();
        controllers.set(id, controller);
        const ctx: PipelineContext = {
            db: server.db,
            registry: server.registry,
            project,
            bus: server.bus,
            runsRoot: projectRunsRoot(server, project.project),
            actor: actor ?? undefined,
            signal: controller.signal,
            telemetry: server.telemetry,
        };
        void (async () => {
            try {
                await run(ctx);
            } catch (error) {
                logger.error({ project: project.project, task, action, err: error });
            } finally {
                if (controllers.get(id) === controller) controllers.delete(id);
                server.feed.check(true);
            }
        })();
        server.feed.check(true);
    }

    function status(context: Context) {
        try {
            const project = projectFor(context, 'view');
            const key = keyOf(context);
            const { service } = serviceFor(context, project);
            const data = service.status(key);
            return successResponse(context, HttpStatusCode.Ok, 'Conflict status', data);
        } catch (error) {
            return serverErrorResponse(context, '[ConflictsHttpService][Status]', error);
        }
    }

    function startImpl(context: Context) {
        const project = projectFor(context, 'run');
        const key = keyOf(context);
        const { service, actor } = serviceFor(context, project);
        const data = service.start(key);
        activity(
            project.project,
            key,
            actor,
            'conflict.started',
            data.clean ? `merged ${data.base} into ${key} without conflicts` : `started conflict resolution for ${key}`,
            { base: data.base, files: data.files.map((f) => f.path) }
        );
        server.feed.check(true);
        return successResponse(
            context,
            HttpStatusCode.Ok,
            data.clean ? 'Base merged cleanly' : 'Conflict resolution started',
            data
        );
    }

    function start(context: Context) {
        try {
            return startImpl(context);
        } catch (error) {
            return serverErrorResponse(context, '[ConflictsHttpService][Start]', error);
        }
    }

    function abort(context: Context) {
        try {
            return abortImpl(context);
        } catch (error) {
            return serverErrorResponse(context, '[ConflictsHttpService][Abort]', error);
        }
    }

    function abortImpl(context: Context) {
        const project = projectFor(context, 'run');
        const key = keyOf(context);
        const { service, actor } = serviceFor(context, project);
        const data = service.abort(key);
        activity(project.project, key, actor, 'conflict.aborted', `aborted conflict resolution for ${key}`);
        server.feed.check(true);
        return successResponse(context, HttpStatusCode.Ok, 'Conflict resolution aborted', data);
    }

    function finishImpl(context: Context, options: { message?: string; next?: 'merge' | 'verify' }) {
        const project = projectFor(context, 'run');
        const key = keyOf(context);
        const { service, actor } = serviceFor(context, project);
        const data = service.finish(key, options.message);
        activity(project.project, key, actor, 'conflict.finished', `resolved conflicts for ${key}`, {
            base: data.base,
            commit: data.commit ?? null,
            next: options.next ?? null,
        });
        if (options.next === 'verify') prepareReverify(project, key);
        const payload = { ...data, ...(options.next ? { next: options.next } : {}) };
        if (options.next === 'verify') {
            activity(project.project, key, actor, 'run.requested', `re-verify requested for ${key}`, {
                action: 'reverify',
            });
            startBackground(context, project, key, 'verify', (ctx) => verifyTask(ctx, key));
        } else if (options.next === 'merge') {
            activity(project.project, key, actor, 'run.requested', `merge requested for ${key}`, { action: 'merge' });
            startBackground(context, project, key, 'merge', (ctx) =>
                mergeTask(ctx, key, { autoFix: true, force: true })
            );
        }
        server.feed.check(true);
        return successResponse(context, HttpStatusCode.Ok, 'Conflicts resolved', payload);
    }

    async function finish(context: Context) {
        try {
            const parsed = conflictFinishSchema.safeParse(await optionalBody(context));
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid body'
                );
            }
            return finishImpl(context, parsed.data);
        } catch (error) {
            return serverErrorResponse(context, '[ConflictsHttpService][Finish]', error);
        }
    }

    async function action(context: Context) {
        try {
            const parsed = conflictActionSchema.safeParse(await optionalBody(context));
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid action'
                );
            }
            if (parsed.data.action === 'start') return startImpl(context);
            if (parsed.data.action === 'abort') return abortImpl(context);
            const finishParsed = conflictFinishSchema.safeParse({
                ...(parsed.data.message === undefined ? {} : { message: parsed.data.message }),
                ...(parsed.data.next === undefined ? {} : { next: parsed.data.next }),
            });
            if (!finishParsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    finishParsed.error.issues[0]?.message ?? 'invalid body'
                );
            }
            return finishImpl(context, finishParsed.data);
        } catch (error) {
            return serverErrorResponse(context, '[ConflictsHttpService][Action]', error);
        }
    }

    function file(context: Context) {
        try {
            const project = projectFor(context, 'view');
            const key = keyOf(context);
            const path = context.req.param('path') ?? '';
            const { service } = serviceFor(context, project);
            const data = service.file(key, path);
            return successResponse(context, HttpStatusCode.Ok, 'Conflicted file', data);
        } catch (error) {
            return serverErrorResponse(context, '[ConflictsHttpService][File]', error);
        }
    }

    async function resolve(context: Context) {
        try {
            const project = projectFor(context, 'run');
            const key = keyOf(context);
            const path = context.req.param('path') ?? '';
            const parsed = conflictFileSchema.safeParse(await optionalBody(context));
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid body'
                );
            }
            const resolution = (parsed.data.resolution ?? parsed.data.mode) as ConflictResolution;
            const { service, actor } = serviceFor(context, project);
            const data = service.resolve(key, path, resolution, parsed.data.content);
            activity(project.project, key, actor, 'conflict.resolved', `resolved ${path} (${resolution})`, {
                path,
                resolution,
            });
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'File resolved', data);
        } catch (error) {
            return serverErrorResponse(context, '[ConflictsHttpService][Resolve]', error);
        }
    }

    return { registerConflictRoutes };
}
