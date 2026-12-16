/** Budget HTTP routes: list budgets with current-month spend, upsert, edit, remove and request an override approval. */

import { type AccessUser, type BudgetScope, isInstanceAdmin } from '@akoso/core';
import { appError } from '@akoso/shared';
import type { Context } from 'hono';
import { bad, errorResponse, serverErrorResponse, successResponse } from '../lib/response';
import { budgetCreateSchema, budgetPatchSchema } from '../lib/validations';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { actorId, currentUser } from './context';

export function budgetsHttpService(server: Server) {
    function registerBudgetRoutes(router: Router) {
        router.get('/budgets', list);
        router.post('/budgets', create);
        router.patch('/budgets/:id', patch);
        router.delete('/budgets/:id', remove);
        router.post('/budgets/:id/override', override);
    }

    function idOf(context: Context): number {
        const value = Number(context.req.param('id'));
        if (!Number.isInteger(value) || value <= 0) {
            throw bad('budget id must be a positive number', HttpStatusCode.NotFound);
        }
        return value;
    }

    async function body<T>(context: Context): Promise<T> {
        try {
            return (await context.req.json()) as T;
        } catch {
            throw bad('the request body must be JSON');
        }
    }

    function adminsOnly(user: AccessUser): void {
        if (!isInstanceAdmin(user)) {
            throw appError('access/forbidden', 'only an instance admin can manage agent or portfolio budgets');
        }
    }

    /** Project budgets need project settings (owner/admin); agent and portfolio budgets are instance-level. */
    function assertCanManage(user: AccessUser, scope: BudgetScope, target: string): void {
        if (scope === 'project') {
            server.access.assertCan(user, target, 'settings');
            return;
        }
        adminsOnly(user);
    }

    function record(
        context: Context,
        project: string | null,
        kind: string,
        message: string,
        data: Record<string, unknown>
    ): void {
        server.repo.activity.create({
            project,
            actor: actorId(server, context),
            kind,
            message,
            data,
        });
    }

    function statusOf(id: number) {
        return server.services.budget.status().find((item) => item.id === id) ?? null;
    }

    function list(context: Context) {
        try {
            const user = currentUser(context);
            const project = context.req.query('project')?.trim();
            let statuses = server.services.budget.status();
            if (project) {
                server.access.assertCan(user, project, 'view');
                statuses = statuses.filter((item) => item.scope === 'project' && item.target === project);
            } else if (!isInstanceAdmin(user)) {
                const visible = new Set(server.access.visibleProjects(user));
                statuses = statuses.filter((item) => item.scope === 'project' && visible.has(item.target));
            }
            return successResponse(context, HttpStatusCode.Ok, 'Budgets listed', statuses);
        } catch (error) {
            return serverErrorResponse(context, '[BudgetsHttpService][List]', error);
        }
    }

    async function create(context: Context) {
        try {
            const user = currentUser(context);
            const parsed = budgetCreateSchema.safeParse(await body<unknown>(context));
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid budget'
                );
            }
            const input = parsed.data;
            let target = input.target.trim();
            if (input.scope === 'portfolio') {
                const portfolio = server.repo.portfolios.findByTarget(target);
                if (!portfolio) throw appError('portfolio/not-found', `no portfolio ${target}`);
                target = portfolio.id;
            }
            assertCanManage(user, input.scope, target);
            const before = server.services.budget.getByScopeTarget(input.scope, target);
            const actor = actorId(server, context);
            const saved = server.services.budget.set(
                {
                    scope: input.scope,
                    target,
                    monthlyCapUsd: input.monthlyCapUsd,
                    ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
                },
                actor
            );
            const project = saved.scope === 'project' ? saved.target : null;
            record(
                context,
                project,
                before ? 'budget.updated' : 'budget.created',
                `${before ? 'set' : 'created'} ${saved.scope} budget for ${saved.target}: $${saved.monthlyCapUsd.toFixed(2)}/month`,
                {
                    budgetId: saved.id,
                    scope: saved.scope,
                    target: saved.target,
                    monthlyCapUsd: saved.monthlyCapUsd,
                    enabled: saved.enabled,
                }
            );
            server.feed.check(true);
            const status = statusOf(saved.id);
            return successResponse(
                context,
                before ? HttpStatusCode.Ok : HttpStatusCode.Created,
                before ? 'Budget updated' : 'Budget created',
                status ?? saved
            );
        } catch (error) {
            return serverErrorResponse(context, '[BudgetsHttpService][Create]', error);
        }
    }

    async function patch(context: Context) {
        try {
            const user = currentUser(context);
            const id = idOf(context);
            const before = server.services.budget.require(id);
            assertCanManage(user, before.scope, before.target);
            const parsed = budgetPatchSchema.safeParse(await body<unknown>(context));
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid budget'
                );
            }
            const actor = actorId(server, context);
            const updated = server.services.budget.update(
                id,
                {
                    ...(parsed.data.monthlyCapUsd !== undefined ? { monthlyCapUsd: parsed.data.monthlyCapUsd } : {}),
                    ...(parsed.data.enabled !== undefined ? { enabled: parsed.data.enabled } : {}),
                },
                actor
            );
            record(
                context,
                updated.scope === 'project' ? updated.target : null,
                'budget.updated',
                `updated ${updated.scope} budget for ${updated.target}: $${updated.monthlyCapUsd.toFixed(2)}/month${updated.enabled ? '' : ' (disabled)'}`,
                {
                    budgetId: updated.id,
                    scope: updated.scope,
                    target: updated.target,
                    monthlyCapUsd: updated.monthlyCapUsd,
                    enabled: updated.enabled,
                }
            );
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Budget updated', statusOf(updated.id) ?? updated);
        } catch (error) {
            return serverErrorResponse(context, '[BudgetsHttpService][Patch]', error);
        }
    }

    function remove(context: Context) {
        try {
            const user = currentUser(context);
            const id = idOf(context);
            const before = server.services.budget.require(id);
            assertCanManage(user, before.scope, before.target);
            server.services.budget.remove(id);
            record(
                context,
                before.scope === 'project' ? before.target : null,
                'budget.deleted',
                `deleted ${before.scope} budget for ${before.target}`,
                { budgetId: before.id, scope: before.scope, target: before.target }
            );
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Budget deleted', { removed: true });
        } catch (error) {
            return serverErrorResponse(context, '[BudgetsHttpService][Delete]', error);
        }
    }

    function override(context: Context) {
        try {
            const user = currentUser(context);
            const id = idOf(context);
            const before = server.services.budget.require(id);
            assertCanManage(user, before.scope, before.target);
            const actor = actorId(server, context);
            const approval = server.services.budget.requestOverride(id, actor ?? null);
            record(
                context,
                before.scope === 'project' ? before.target : null,
                'budget.override_requested',
                `requested an override for the ${before.scope} budget ${before.target}`,
                {
                    budgetId: before.id,
                    scope: before.scope,
                    target: before.target,
                    approvalId: approval.id,
                }
            );
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Override requested', approval);
        } catch (error) {
            return serverErrorResponse(context, '[BudgetsHttpService][Override]', error);
        }
    }

    return { registerBudgetRoutes };
}
