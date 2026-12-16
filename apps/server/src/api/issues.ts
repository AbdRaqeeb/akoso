import { getProject, loadProject } from '@akoso/config';
import {
    cleanTask,
    type Issue,
    type IssuePatch,
    mergeTask,
    type PipelineContext,
    runTask,
    verifyTask,
} from '@akoso/core';
import { type Database, ISSUE_STATUSES, type IssueStatus, writeTx } from '@akoso/db';
import { logger } from '@akoso/shared';
import type { Context } from 'hono';
import { bad, errorResponse, serverErrorResponse, successResponse } from '../lib/response';
import { issueCreateSchema, issuePatchSchema, runActionSchema } from '../lib/validations';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { actorId, currentUser, displayName, projectRunsRoot } from './context';
import { unblockIssue } from './problems';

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
        router.post('/projects/:project/issues/:key/unblock', unblock);
        router.post('/projects/:project/issues/:key/run', runAction);
    }

    function repo() {
        return server.services.issue;
    }

    function projectFor(context: Context, action: Parameters<typeof server.access.assertCan>[2]): string {
        const name = context.req.param('project') ?? '';
        server.access.assertCan(currentUser(context), name, action);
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
            const user = currentUser(context);
            const filter = {
                status: statuses(q.status),
                label: q.label,
                assignee: q.assignee,
                text: q.q,
            };
            let data: Issue[];
            if (q.portfolio) {
                const board = server.services.portfolios.board(user, q.portfolio, {});
                let projects = board.projects;
                if (q.project) {
                    if (!board.projects.includes(q.project)) {
                        throw bad(`no project ${q.project} in portfolio ${q.portfolio}`, HttpStatusCode.NotFound);
                    }
                    projects = [q.project];
                }
                data = repo().list({ ...filter, projects });
            } else if (q.project) {
                server.access.assertCan(user, q.project, 'view');
                data = repo().list({ ...filter, project: q.project });
            } else {
                const visible = server.access.visibleProjects(user);
                data = repo().list({ ...filter, projects: visible });
            }
            return successResponse(context, HttpStatusCode.Ok, 'Issues listed', data);
        } catch (error) {
            return serverErrorResponse(context, '[IssuesHttpService][List]', error);
        }
    }

    async function create(context: Context) {
        try {
            const name = projectFor(context, 'edit_issue');
            const parsed = issueCreateSchema.safeParse(await body<unknown>(context));
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid body'
                );
            }
            const input = parsed.data;
            const actor = actorId(server, context);
            const created = repo().create(
                {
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
                    goalId: input.goalId,
                },
                actor ?? undefined
            );
            if (actor) {
                server.repo.activity.create({
                    project: name,
                    task: created.key,
                    actor,
                    kind: 'issue.created',
                    message: `created ${created.key}: ${created.title}`,
                });
            }
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Created, 'Issue created', created);
        } catch (error) {
            return serverErrorResponse(context, '[IssuesHttpService][Create]', error);
        }
    }

    async function reorder(context: Context) {
        try {
            const name = projectFor(context, 'edit_issue');
            const input = await body<{ keys?: unknown }>(context);
            const keys =
                Array.isArray(input.keys) && input.keys.every((k) => typeof k === 'string')
                    ? (input.keys as string[])
                    : [];
            const actor = actorId(server, context);
            writeTx(server.db, () => {
                const found = keys.map((key) => repo().require(name, key));
                const slots = found.map((i) => i.position).sort((a, b) => a - b);
                const distinct = new Set(slots).size === slots.length;
                found.forEach((issue, index) => {
                    const position = distinct ? (slots[index] as number) : (slots[0] ?? 0) + index;
                    if (issue.position !== position) repo().update(name, issue.key, { position }, actor ?? undefined);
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
            const name = projectFor(context, 'view');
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
            const user = currentUser(context);
            const name = projectFor(context, 'view');
            const parsed = issuePatchSchema.safeParse(await body<unknown>(context));
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid body'
                );
            }
            const input = parsed.data;
            if (input.status !== undefined) server.access.assertCan(user, name, 'move');
            const editsSomething = [
                input.title,
                input.body,
                input.acceptance,
                input.labels,
                input.priority,
                input.assignee,
                input.parentKey,
                input.goalId,
                input.blockedReason,
                input.blockedAt,
            ].some((value) => value !== undefined);
            if (editsSomething || input.status === undefined) server.access.assertCan(user, name, 'edit_issue');
            const patchBody: IssuePatch = {
                title: input.title,
                body: input.body,
                acceptance: input.acceptance,
                labels: input.labels,
                status: input.status as IssueStatus | undefined,
                priority: input.priority,
                assignee: input.assignee,
                parentKey: input.parentKey,
                goalId: input.goalId,
                blockedReason: input.blockedReason,
                blockedAt: input.blockedAt,
            };
            const actor = actorId(server, context);
            const data = repo().update(name, context.req.param('key') ?? '', patchBody, actor ?? undefined);
            if (actor) {
                server.repo.activity.create({
                    project: name,
                    task: data.key,
                    actor,
                    kind: 'issue.updated',
                    message: `updated ${data.key}`,
                });
            }
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Issue updated', data);
        } catch (error) {
            return serverErrorResponse(context, '[IssuesHttpService][Patch]', error);
        }
    }

    async function comment(context: Context) {
        try {
            const user = currentUser(context);
            const name = projectFor(context, 'comment');
            const input = await body<{ body?: unknown }>(context);
            const text = typeof input.body === 'string' ? input.body : undefined;
            if (!text?.trim()) throw bad('comment text is required');
            const author = displayName(user);
            const actor = actorId(server, context);
            const data = repo().comment(name, context.req.param('key') ?? '', {
                author,
                body: text,
                authorKind: 'human',
                authorUserId: actor,
            });
            if (actor) {
                server.repo.activity.create({
                    project: name,
                    task: context.req.param('key') ?? '',
                    actor,
                    kind: 'issue.commented',
                    message: `${author} commented`,
                });
            }
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Created, 'Comment added', data);
        } catch (error) {
            return serverErrorResponse(context, '[IssuesHttpService][Comment]', error);
        }
    }

    async function addBlocker(context: Context) {
        try {
            const name = projectFor(context, 'edit_issue');
            const input = await body<{ key?: unknown }>(context);
            const blocker = typeof input.key === 'string' ? input.key : undefined;
            if (!blocker) throw bad('key is required');
            const actor = actorId(server, context);
            const data = repo().addBlocker(name, context.req.param('key') ?? '', blocker, actor ?? undefined);
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Blocker added', data);
        } catch (error) {
            return serverErrorResponse(context, '[IssuesHttpService][AddBlocker]', error);
        }
    }

    function removeBlocker(context: Context) {
        try {
            const name = projectFor(context, 'edit_issue');
            const actor = actorId(server, context);
            const data = repo().removeBlocker(
                name,
                context.req.param('key') ?? '',
                context.req.param('other') ?? '',
                actor ?? undefined
            );
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Blocker removed', data);
        } catch (error) {
            return serverErrorResponse(context, '[IssuesHttpService][RemoveBlocker]', error);
        }
    }

    function unblock(context: Context) {
        try {
            const name = projectFor(context, 'edit_issue');
            const key = context.req.param('key') ?? '';
            const actor = actorId(server, context);
            const data = unblockIssue(server, name, key, actor);
            if (actor) {
                server.repo.activity.create({
                    project: name,
                    task: key,
                    actor,
                    kind: 'issue.updated',
                    message: `unblocked ${key}`,
                });
            }
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Issue unblocked', data);
        } catch (error) {
            return serverErrorResponse(context, '[IssuesHttpService][Unblock]', error);
        }
    }

    async function runAction(context: Context) {
        try {
            const name = projectFor(context, 'run');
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
            const actor = actorId(server, context);
            if (actor) {
                server.repo.activity.create({
                    project: name,
                    task: key,
                    actor,
                    kind: 'run.requested',
                    message: `${action} requested`,
                    data: { action },
                });
            }
            const ctx: PipelineContext = {
                db: server.db as Database,
                registry: server.registry,
                project: loadProject(row.path),
                bus: server.bus,
                runsRoot: projectRunsRoot(server, name),
                actor: actor ?? undefined,
                telemetry: server.telemetry,
            };
            void (async () => {
                try {
                    if (action === 'run') await runTask(ctx, key, { note });
                    else if (action === 'resume') await runTask(ctx, key, { resume: true, note });
                    else if (action === 'verify') await verifyTask(ctx, key);
                    else if (action === 'merge') await mergeTask(ctx, key, { autoFix: true });
                    else cleanTask(ctx, key);
                } catch (error) {
                    logger.error({ project: name, task: key, action, err: error });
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
