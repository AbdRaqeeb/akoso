/** Portfolios HTTP routes: visible list/detail/board and admin-only CRUD + project assignment. */

import { ISSUE_STATUSES, type IssueStatus } from '@akoso/db';
import { appError } from '@akoso/shared';
import type { Context } from 'hono';
import { bad, errorResponse, serverErrorResponse, successResponse } from '../lib/response';
import { portfolioCreateSchema, portfolioPatchSchema, portfolioProjectsSchema } from '../lib/validations';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { actorId, currentUser } from './context';

export function portfoliosHttpService(server: Server) {
    function registerPortfolioRoutes(router: Router) {
        router.get('/portfolios', list);
        router.post('/portfolios', create);
        router.get('/portfolios/:id', get);
        router.patch('/portfolios/:id', patch);
        router.delete('/portfolios/:id', remove);
        router.put('/portfolios/:id/projects', setProjects);
        router.post('/portfolios/:id/projects/:project', assignProject);
        router.delete('/portfolios/:id/projects/:project', unassignProject);
        router.get('/portfolios/:id/board', board);
    }

    async function body<T>(context: Context): Promise<T> {
        try {
            return (await context.req.json()) as T;
        } catch {
            throw bad('the request body must be JSON');
        }
    }

    function record(
        context: Context,
        project: string | null,
        kind: string,
        message: string,
        data: Record<string, unknown>
    ): void {
        server.repo.activity.create({ project, actor: actorId(server, context), kind, message, data });
    }

    function list(context: Context) {
        try {
            const user = currentUser(context);
            const data = server.services.portfolios.list(user);
            return successResponse(context, HttpStatusCode.Ok, 'Portfolios listed', data);
        } catch (error) {
            return serverErrorResponse(context, '[PortfoliosHttpService][List]', error);
        }
    }

    async function create(context: Context) {
        try {
            const user = currentUser(context);
            const parsed = portfolioCreateSchema.safeParse(await body<unknown>(context));
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid portfolio'
                );
            }
            const actor = actorId(server, context);
            const saved = server.services.portfolios.create(user, parsed.data, actor ?? undefined);
            record(context, null, 'portfolio.created', `created portfolio ${saved.name}`, { portfolioId: saved.id });
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Created, 'Portfolio created', saved);
        } catch (error) {
            return serverErrorResponse(context, '[PortfoliosHttpService][Create]', error);
        }
    }

    function get(context: Context) {
        try {
            const user = currentUser(context);
            const id = context.req.param('id') ?? '';
            const data = server.services.portfolios.detail(user, id);
            return successResponse(context, HttpStatusCode.Ok, 'Portfolio found', data);
        } catch (error) {
            return serverErrorResponse(context, '[PortfoliosHttpService][Get]', error);
        }
    }

    async function patch(context: Context) {
        try {
            const user = currentUser(context);
            const id = context.req.param('id') ?? '';
            const parsed = portfolioPatchSchema.safeParse(await body<unknown>(context));
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid portfolio'
                );
            }
            const actor = actorId(server, context);
            const saved = server.services.portfolios.update(user, id, parsed.data, actor ?? undefined);
            record(context, null, 'portfolio.updated', `updated portfolio ${saved.name}`, { portfolioId: saved.id });
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Portfolio updated', saved);
        } catch (error) {
            return serverErrorResponse(context, '[PortfoliosHttpService][Patch]', error);
        }
    }

    function remove(context: Context) {
        try {
            const user = currentUser(context);
            const id = context.req.param('id') ?? '';
            const before = server.services.portfolios.require(id);
            server.services.portfolios.remove(user, id);
            record(context, null, 'portfolio.deleted', `deleted portfolio ${before.name}`, { portfolioId: id });
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Portfolio deleted', { removed: true });
        } catch (error) {
            return serverErrorResponse(context, '[PortfoliosHttpService][Delete]', error);
        }
    }

    async function setProjects(context: Context) {
        try {
            const user = currentUser(context);
            const id = context.req.param('id') ?? '';
            const parsed = portfolioProjectsSchema.safeParse(await body<unknown>(context));
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid projects'
                );
            }
            const saved = server.services.portfolios.setProjects(user, id, parsed.data.projects);
            record(context, null, 'portfolio.updated', `set projects in portfolio ${saved.name}`, {
                portfolioId: saved.id,
                projects: parsed.data.projects,
            });
            server.feed.check(true);
            const data = server.services.portfolios.detail(user, saved.id);
            return successResponse(context, HttpStatusCode.Ok, 'Portfolio projects updated', data);
        } catch (error) {
            return serverErrorResponse(context, '[PortfoliosHttpService][SetProjects]', error);
        }
    }

    function assignProject(context: Context) {
        try {
            const user = currentUser(context);
            const id = context.req.param('id') ?? '';
            const project = context.req.param('project') ?? '';
            const saved = server.services.portfolios.assignProject(user, id, project);
            record(context, project, 'portfolio.project_assigned', `assigned ${project} to portfolio ${saved.name}`, {
                portfolioId: saved.id,
                project,
            });
            server.feed.check(true);
            const data = server.services.portfolios.detail(user, saved.id);
            return successResponse(context, HttpStatusCode.Ok, 'Project assigned', data);
        } catch (error) {
            return serverErrorResponse(context, '[PortfoliosHttpService][AssignProject]', error);
        }
    }

    function unassignProject(context: Context) {
        try {
            const user = currentUser(context);
            const id = context.req.param('id') ?? '';
            const project = context.req.param('project') ?? '';
            const portfolio = server.services.portfolios.require(id);
            server.services.portfolios.unassignProject(user, id, project);
            record(context, project, 'portfolio.project_removed', `moved ${project} back to the default portfolio`, {
                portfolioId: portfolio.id,
                project,
            });
            server.feed.check(true);
            const data = server.services.portfolios.detail(user, portfolio.id);
            return successResponse(context, HttpStatusCode.Ok, 'Project removed from portfolio', data);
        } catch (error) {
            return serverErrorResponse(context, '[PortfoliosHttpService][UnassignProject]', error);
        }
    }

    function statusFilter(raw: string | undefined): IssueStatus | IssueStatus[] | undefined {
        if (!raw) return undefined;
        const parts = raw.split(',').filter(Boolean);
        for (const status of parts) {
            if (!(ISSUE_STATUSES as readonly string[]).includes(status)) {
                throw appError('portfolio/invalid', `unknown status: ${status}`);
            }
        }
        return parts.length === 1 ? (parts[0] as IssueStatus) : (parts as IssueStatus[]);
    }

    function board(context: Context) {
        try {
            const user = currentUser(context);
            const id = context.req.param('id') ?? '';
            const q = context.req.query();
            const limitRaw = q.limit;
            let limit: number | undefined;
            if (limitRaw !== undefined) {
                const value = Number(limitRaw);
                if (!Number.isInteger(value) || value <= 0) throw bad('limit must be a positive integer');
                limit = value;
            }
            const data = server.services.portfolios.board(user, id, {
                ...(q.project ? { project: q.project } : {}),
                ...(q.status ? { status: statusFilter(q.status) } : {}),
                ...(q.text ? { text: q.text } : {}),
                ...(limit !== undefined ? { limit } : {}),
            });
            return successResponse(context, HttpStatusCode.Ok, 'Portfolio board loaded', data);
        } catch (error) {
            return serverErrorResponse(context, '[PortfoliosHttpService][Board]', error);
        }
    }

    return { registerPortfolioRoutes };
}
