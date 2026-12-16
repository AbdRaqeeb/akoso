/** Client-side labels and permission rules for approvals (T26). */

import type { Tone } from '../components/ui';
import type { Approval, ApprovalStatus } from './types';

export const APPROVAL_KIND_LABEL: Record<string, string> = {
    plan: 'Plan',
    agent: 'Agent',
    merge: 'Merge',
    budget: 'Budget',
};

export const APPROVAL_STATUS_LABEL: Record<ApprovalStatus, string> = {
    pending: 'Pending',
    approved: 'Approved',
    rejected: 'Rejected',
    revision: 'Revision requested',
};

export function approvalKindLabel(kind: string): string {
    return APPROVAL_KIND_LABEL[kind] ?? kind;
}

export function approvalKindTone(kind: string): Tone {
    if (kind === 'merge') return 'merge';
    if (kind === 'agent') return 'live';
    if (kind === 'approved') return 'done';
    return 'wait';
}

export function approvalStatusLabel(status: ApprovalStatus): string {
    return APPROVAL_STATUS_LABEL[status] ?? status;
}

function text(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

export function approvalRequester(approval: Approval): string | null {
    const payload = approval.payload;
    return (
        approval.requesterAgent ||
        text(payload.requesterAgent) ||
        text(payload.requestedByAgent) ||
        text(payload.requester) ||
        approval.requestedBy ||
        text(payload.agent) ||
        null
    );
}

export function approvalSummary(approval: Approval): string {
    const p = approval.payload;
    if (approval.kind === 'plan') {
        const summary = text(p.summary) || `Plan for ${approval.subject}`;
        const drafts = Array.isArray(p.issueKeys) ? p.issueKeys.length : 0;
        return drafts ? `${summary} · ${drafts} draft issue${drafts === 1 ? '' : 's'}` : summary;
    }
    if (approval.kind === 'agent') {
        const name = text(p.name) || approval.subject.replace(/^agent:/, '');
        const role = text(p.role);
        const runner = text(p.runner);
        const model = text(p.model);
        const bits = [name, role, runner ? `${runner}${model ? `:${model}` : ''}` : ''].filter(Boolean);
        return `Create agent ${bits.join(' · ')}`;
    }
    if (approval.kind === 'merge') {
        const title = text(p.title);
        const key = text(p.issueKey) || text(p.task) || approval.subject.replace(/^issue:/, '');
        return `Merge ${key}${title ? `: ${title}` : ''}`;
    }
    if (approval.kind === 'budget') {
        const scope = text(p.budgetScope);
        const target = text(p.budgetTarget) || text(p.target);
        const period = text(p.period);
        return `Override ${scope} budget for ${target}${period ? ` (${period})` : ''}`.trim();
    }
    return text(p.summary) || approval.subject;
}

/** Whether the signed-in user may approve/reject/revise this approval. */
export function canDecideApproval(
    approval: Pick<Approval, 'project'>,
    opts: { canProject: (action: 'approve') => boolean; isAdmin: boolean }
): boolean {
    if (approval.project === null) return opts.isAdmin;
    return opts.canProject('approve');
}
