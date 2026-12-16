/**
 * Approvals HTTP routes (T26): list visible pending/recent approvals, show
 * one, and decide (approve, reject or revise with a note). Project approvals
 * are bounded by the project's `approve` permission (members/owners/admins);
 * viewers can read but not decide; hidden projects return 404; global/mission
 * approvals are instance-admin only.
 */

import {
    type Approval,
    type ApprovalStatus,
    isInstanceAdmin,
    newApprovalDecisionService,
    requesterAgentOf,
} from '@akoso/core';
import { appError } from '@akoso/shared';
import type { Context } from 'hono';
import { bad, errorResponse, serverErrorResponse, successResponse } from '../lib/response';
import { approvalDecideSchema } from '../lib/validations';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { actorId, currentUser, displayName, projectRunsRoot } from './context';

const STATUSES: ApprovalStatus[] = ['pending', 'approved', 'rejected', 'revision'];

export function approvalsHttpService(server: Server) {
    const decisions = newApprovalDecisionService({
        db: server.db,
        repo: server.repo,
        registry: server.registry,
        bus: server.bus,
        runsRoot: (project) => projectRunsRoot(server, project),
        telemetry: server.telemetry,
    });

    function registerApprovalRoutes(router: Router) {
        router.get('/approvals', list);
        router.get('/approvals/:id', get);
        router.post('/approvals/:id/decide', (context) => decide(context));
        router.post('/approvals/:id/approve', (context) => decide(context, 'approve'));
        router.post('/approvals/:id/reject', (context) => decide(context, 'reject'));
        router.post('/approvals/:id/revise', (context) => decide(context, 'revise'));
    }

    function idOf(context: Context): number {
        const value = Number(context.req.param('id'));
        if (!Number.isInteger(value) || value <= 0) {
            throw bad('approval id must be a positive number', HttpStatusCode.NotFound);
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

    function viewApproval(context: Context, approval: Approval): Approval & { requesterAgent: string | null } {
        const user = currentUser(context);
        if (approval.project !== null) {
            server.access.assertCan(user, approval.project, 'view');
        } else if (!isInstanceAdmin(user)) {
            throw appError('access/forbidden', 'only an instance admin can see global approvals');
        }
        return { ...approval, requesterAgent: requesterAgentOf(approval) };
    }

    function list(context: Context) {
        try {
            const user = currentUser(context);
            const admin = isInstanceAdmin(user);
            const query = context.req.query();
            const project = query.project?.trim();
            if (project) server.access.assertCan(user, project, 'view');
            const status = query.status?.trim();
            if (status && status !== 'all' && !(STATUSES as string[]).includes(status)) {
                throw bad(`status must be one of: pending, approved, rejected, revision, all`);
            }
            const includeAll = status === 'all' || query.all === '1' || query.all === 'true';
            const effectiveStatus = includeAll ? undefined : ((status || 'pending') as ApprovalStatus);
            const limit = Math.min(500, Math.max(1, Number(query.limit ?? 100) || 100));
            const visible = new Set(server.access.visibleProjects(user));
            const rows = server.repo.approvals
                .list({
                    ...(project ? { project } : {}),
                    ...(query.kind?.trim() ? { kind: query.kind.trim() } : {}),
                    ...(effectiveStatus ? { status: effectiveStatus } : {}),
                    limit,
                })
                .filter((approval) => {
                    if (project) return approval.project === project;
                    if (approval.project !== null) return visible.has(approval.project);
                    return admin;
                })
                .map((approval) => ({ ...approval, requesterAgent: requesterAgentOf(approval) }));
            return successResponse(context, HttpStatusCode.Ok, 'Approvals listed', rows);
        } catch (error) {
            return serverErrorResponse(context, '[ApprovalsHttpService][List]', error);
        }
    }

    function get(context: Context) {
        try {
            const id = idOf(context);
            const approval = server.repo.approvals.require(id);
            return successResponse(context, HttpStatusCode.Ok, 'Approval found', viewApproval(context, approval));
        } catch (error) {
            return serverErrorResponse(context, '[ApprovalsHttpService][Get]', error);
        }
    }

    async function decide(context: Context, forced?: 'approve' | 'reject' | 'revise') {
        try {
            const user = currentUser(context);
            const id = idOf(context);
            const approval = server.repo.approvals.require(id);
            if (approval.status !== 'pending') {
                throw appError('approval/conflict', `approval ${id} was already ${approval.status}`);
            }
            if (approval.project !== null) {
                server.access.assertCan(user, approval.project, 'approve');
            } else if (!isInstanceAdmin(user)) {
                throw appError('access/forbidden', 'only an instance admin can decide global approvals');
            }
            let raw: unknown;
            if (forced) {
                const parsedBody = await body<Record<string, unknown>>(context).catch(
                    () => ({}) as Record<string, unknown>
                );
                raw = { ...parsedBody, decision: forced };
            } else {
                raw = await body<unknown>(context);
            }
            const parsed = approvalDecideSchema.safeParse(raw);
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid decision'
                );
            }
            const decidedBy = actorId(server, context) ?? displayName(user);
            const result = await decisions.decide(id, {
                decision: parsed.data.decision,
                ...(parsed.data.note !== undefined ? { note: parsed.data.note } : {}),
                decidedBy,
            });
            server.feed.check(true);
            const label =
                result.decision === 'approve'
                    ? 'Approval approved'
                    : result.decision === 'reject'
                      ? 'Approval rejected'
                      : 'Revision requested';
            return successResponse(context, HttpStatusCode.Ok, label, result);
        } catch (error) {
            return serverErrorResponse(context, '[ApprovalsHttpService][Decide]', error);
        }
    }

    return { registerApprovalRoutes };
}
