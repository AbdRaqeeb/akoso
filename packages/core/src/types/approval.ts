/** Approvals: a pending decision on a plan, merge or other gated action (T22, expanded in T26). */

import type { ApprovalStatus } from '@akoso/db';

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

export interface ApprovalDecision {
    status: ApprovalDecisionStatus;
    decidedBy?: string | null;
    note?: string | null;
}

export type ApprovalStore = { DB: import('@akoso/db').Database };

export interface ApprovalRepository {
    create(input: NewApproval): Approval;
    get(id: number): Approval | null;
    require(id: number): Approval;
    list(filter?: ApprovalFilter): Approval[];
    decide(id: number, decision: ApprovalDecision): Approval;
}

export interface ApprovalService extends ApprovalRepository {}
