import { getProject, loadProject } from '@alakoso/config';
import { cleanTask, type IssuePatch, mergeTask, type PipelineContext, runTask, verifyTask } from '@alakoso/core';
import { type Database, ISSUE_STATUSES, type IssueStatus, writeTx } from '@alakoso/db';
import type { Context } from 'hono';
import { bad, errorResponse, serverErrorResponse, successResponse } from '../lib/response';
import { issueCreateSchema, issuePatchSchema, runActionSchema } from '../lib/validations';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';

export function issuesHttpService(server: Server) {
    function registerIssueRoutes(router: Router) {
        router.get('/issues', list);
        router.post('/projects/:project/issues', create);
        router.post('/projects/:project/issues/reorder', reorder);
        router.get('/projects/:project/issues/:key', get);
        router.patch('/projects/:project/issues/:key', patch);
        router.post('/projects/:project/issues/:key/comments', comment);
        router.post('/projects/:project/issues/:key/blockers', addBlocker);
        router.delete('/projects/:project/issues/:key/blockers/:other', removeBlocker);
        router.post('/projects/:project/issues/:key/run', runAction);
    }

    function repo() {
        return server.services.issue;
    }

    function project(name: string | undefined): string {
        if (!name || !getProject(server.db, name)) throw bad(`unknown project: ${name ?? ''}`, HttpStatusCode.NotFound);
        return name;
    }

    function statuses(value: string | undefined): IssueStatus[] | undefined {
        if (!value) return undefined;
        const list = value.split(',').filter(Boolean);
        for (const s of list) {
            if (!(ISSUE_STATUSES as readonly string[]).includes(s)) throw bad(`unknown status: ${s}`);
        }
        return list as IssueStatus[];
    }

    async function body<T>(context: Context): Promise<T> {
        try {
            return (await context.req.json()) as T;
        } catch {
            throw bad('the request body must be JSON');
        }
    }

    function list(context: Context) {
        try {
            const q = context.req.query();
            if (q.project) project(q.project);
            const data = repo().list({
                project: q.project,
                status: statuses(q.status),
                label: q.label,
                assignee: q.assignee,
                text: q.q,
            });
            return successResponse(context, HttpStatusCode.Ok, 'Issues listed', data);
        } catch (error) {
            return serverErrorResponse(context, '[IssuesHttpService][List]', error);
        }
    }

    async function create(context: Context) {
        try {
            const name = project(context.req.param('project'));
            const parsed = issueCreateSchema.safeParse(await body<unknown>(context));
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid body'
                );
            }
            const input = parsed.data;
            const created = repo().create({
                project: name,
                title: input.title,
                body: input.body,
                acceptance: input.acceptance,
                labels: input.labels,
                blockedBy: input.blockedBy,
                status: input.status as IssueStatus | undefined,
                priority: input.priority,
                assignee: input.assignee,
                parentKey: input.parentKey,
            });
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Created, 'Issue created', created);
        } catch (error) {
            return serverErrorResponse(context, '[IssuesHttpService][Create]', error);
        }
    }

    async function reorder(context: Context) {
        try {
            const name = project(context.req.param('project'));
            const input = await body<{ keys?: unknown }>(context);
            const keys =
                Array.isArray(input.keys) && input.keys.every((k) => typeof k === 'string')
                    ? (input.keys as string[])
                    : [];
            writeTx(server.db, () => {
                const found = keys.map((key) => repo().require(name, key));
                const slots = found.map((i) => i.position).sort((a, b) => a - b);
                const distinct = new Set(slots).size === slots.length;
                found.forEach((issue, index) => {
                    const position = distinct ? (slots[index] as number) : (slots[0] ?? 0) + index;
                    if (issue.position !== position) repo().update(name, issue.key, { position });
                });
            });
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Reordered', { ok: true });
        } catch (error) {
            return serverErrorResponse(context, '[IssuesHttpService][Reorder]', error);
        }
    }

    function get(context: Context) {
        try {
            const name = project(context.req.param('project'));
            const key = context.req.param('key') ?? '';
            const data = {
                ...repo().require(name, key),
                comments: repo().comments(name, key),
                openBlockers: repo().openBlockers(name, key),
            };
            return successResponse(context, HttpStatusCode.Ok, 'Issue found', data);
        } catch (error) {
            return serverErrorResponse(context, '[IssuesHttpService][Get]', error);
        }
    }

    async function patch(context: Context) {
        try {
            const name = project(context.req.param('project'));
            const parsed = issuePatchSchema.safeParse(await body<unknown>(context));
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid body'
                );
            }
            const patchBody: IssuePatch = {
                title: parsed.data.title,
                body: parsed.data.body,
                acceptance: parsed.data.acceptance,
                labels: parsed.data.labels,
                status: parsed.data.status as IssueStatus | undefined,
                priority: parsed.data.priority,
                assignee: parsed.data.assignee,
                parentKey: parsed.data.parentKey,
            };
            const data = repo().update(name, context.req.param('key') ?? '', patchBody);
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Issue updated', data);
        } catch (error) {
            return serverErrorResponse(context, '[IssuesHttpService][Patch]', error);
        }
    }

    async function comment(context: Context) {
        try {
            const name = project(context.req.param('project'));
            const input = await body<{ body?: unknown; author?: unknown }>(context);
            const text = typeof input.body === 'string' ? input.body : undefined;
            if (!text?.trim()) throw bad('comment text is required');
            const author = (typeof input.author === 'string' && input.author) || 'you';
            const data = repo().comment(name, context.req.param('key') ?? '', { author, body: text });
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Created, 'Comment added', data);
        } catch (error) {
            return serverErrorResponse(context, '[IssuesHttpService][Comment]', error);
        }
    }

    async function addBlocker(context: Context) {
        try {
            const name = project(context.req.param('project'));
            const input = await body<{ key?: unknown }>(context);
            const blocker = typeof input.key === 'string' ? input.key : undefined;
            if (!blocker) throw bad('key is required');
            const data = repo().addBlocker(name, context.req.param('key') ?? '', blocker);
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Blocker added', data);
        } catch (error) {
            return serverErrorResponse(context, '[IssuesHttpService][AddBlocker]', error);
        }
    }

    function removeBlocker(context: Context) {
        try {
            const name = project(context.req.param('project'));
            const data = repo().removeBlocker(name, context.req.param('key') ?? '', context.req.param('other') ?? '');
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Blocker removed', data);
        } catch (error) {
            return serverErrorResponse(context, '[IssuesHttpService][RemoveBlocker]', error);
        }
    }

    async function runAction(context: Context) {
        try {
            const name = project(context.req.param('project'));
            const key = context.req.param('key') ?? '';
            const parsed = runActionSchema.safeParse(await body<unknown>(context));
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid action'
                );
            }
            const { action, note } = parsed.data;
            repo().require(name, key);
            const row = getProject(server.db, name);
            if (!row) throw bad(`unknown project: ${name}`, HttpStatusCode.NotFound);
            const ctx: PipelineContext = {
                db: server.db as Database,
                registry: server.registry,
                project: loadProject(row.path),
                bus: server.bus,
            };
            void (async () => {
                try {
                    if (action === 'run') await runTask(ctx, key, { note });
                    else if (action === 'resume') await runTask(ctx, key, { resume: true, note });
                    else if (action === 'verify') await verifyTask(ctx, key);
                    else if (action === 'merge') await mergeTask(ctx, key, { autoFix: true });
                    else cleanTask(ctx, key);
                } catch (error) {
                    console.error(
                        `[alakoso] ${name}/${key} ${action} failed:`,
                        error instanceof Error ? error.message : error
                    );
                } finally {
                    server.feed.check(true);
                }
            })();
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Accepted, 'Action started', { ok: true, action });
        } catch (error) {
            return serverErrorResponse(context, '[IssuesHttpService][RunAction]', error);
        }
    }

    return { registerIssueRoutes };
}
