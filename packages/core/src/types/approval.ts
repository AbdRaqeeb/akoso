/**
 * Approvals (T22, T26): pending decisions on plans, new named agents, merges
 * when auto-merge is off, and budget overrides. A decision is approve, reject
 * or revise (with a note sent back to the requester agent).
 */

import type { ApprovalStatus, Database } from '@akoso/db';

export type { ApprovalStatus };

import type { Agent } from './agent';
import type { EventBus } from './events';
import type { Issue } from './issue';
import type { Run } from './run';

export const APPROVAL_KINDS = ['plan', 'agent', 'merge', 'budget'] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];

export type ApprovalDecisionChoice = 'approve' | 'reject' | 'revise';
export type ApprovalDecisionStatus = Exclude<ApprovalStatus, 'pending'>;

export interface Approval {
    id: number;
    project: string | null;
    kind: string;
    status: ApprovalStatus;
    /** What the approval is about, e.g. `goal:12` for a plan. */
    subject: string;
    payload: Record<string, unknown>;
    requestedBy: string | null;
    decidedBy: string | null;
    note: string | null;
    createdAt: string;
    decidedAt: string | null;
}

export interface NewApproval {
    project?: string | null;
    kind: string;
    subject: string;
    payload?: Record<string, unknown>;
    requestedBy?: string | null;
    note?: string | null;
}

export interface ApprovalFilter {
    project?: string;
    kind?: string;
    status?: ApprovalStatus;
    subject?: string;
    limit?: number;
}

/** Repository decision row update (status form, used internally and by legacy callers). */
export interface ApprovalDecision {
    status: ApprovalDecisionStatus;
    decidedBy?: string | null;
    note?: string | null;
}

/** High-level decision input: `decision` (approve/reject/revise) or legacy `status`. */
export interface DecideApprovalInput {
    decision?: ApprovalDecisionChoice;
    status?: ApprovalDecisionStatus;
    decidedBy?: string | null;
    note?: string | null;
}

export interface ApprovalEffect {
    kind: string;
    decision: ApprovalDecisionChoice;
    project?: string | null;
    /** Agent that should wake for this decision, when there is one. */
    wakeAgent?: string | null;
    /** Plan: draft issues moved to todo; merge: resulting run; agent: created agent. */
    issues?: Issue[];
    run?: Run;
    agent?: Agent;
    file?: string;
}

export interface ApprovalDecisionResult {
    approval: Approval;
    decision: ApprovalDecisionChoice;
    effects: ApprovalEffect;
}

export type ApprovalStore = { DB: Database };

export interface ApprovalRepository {
    create(input: NewApproval): Approval;
    get(id: number): Approval | null;
    require(id: number): Approval;
    list(filter?: ApprovalFilter): Approval[];
    decide(id: number, decision: ApprovalDecision): Approval;
}

export interface ApprovalServiceInput {
    approvals: ApprovalRepository;
    bus?: EventBus;
}

export interface ApprovalService extends ApprovalRepository {}

/** Full decision service: validates, records attribution, dispatches per kind and wakes requesters. */
export interface ApprovalDecisionService {
    decide(id: number, input: DecideApprovalInput): Promise<ApprovalDecisionResult>;
}
