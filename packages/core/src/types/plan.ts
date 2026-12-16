/**
 * Lead plans: the lead agent replies with a JSON plan; the Plan service turns
 * its tasks into draft issues linked to a goal and records one pending
 * `approval` of kind `plan`. The lead may also propose new named agents, each
 * recorded as a pending `approval` of kind `agent`. Approving moves drafts to
 * `todo` (or creates the agent file).
 */

import type { WakeTrigger } from './agent';
import type { Approval } from './approval';
import type { Issue } from './issue';

export interface PlanTask {
    title: string;
    body: string;
    acceptance: string[];
    labels: string[];
    /** Suggested agent name or role (stored on the draft issue as-is). */
    assignee: string | null;
    priority: number;
    /** References: another task title, `#<1-based index>` or an existing issue key in the project. */
    blockedBy: string[];
}

export interface ProposedAgent {
    name: string;
    role: string;
    runner: string;
    model: string;
    skills: string[];
    manager: string | null;
    timeout_min: number;
    heartbeat_min: number;
    wake_triggers: WakeTrigger[];
    instructions: string;
}

export interface LeadPlan {
    summary: string;
    tasks: PlanTask[];
    agents?: ProposedAgent[];
}

export interface PlanGoalInput {
    goalId: number;
    /** Target project for a mission goal; ignored (must match) for project goals. */
    project?: string;
    /** Person requesting the plan (user id or CLI label). */
    actor?: string;
    /** Database user id for the run's created_by (runs.created_by references users); null for CLI/legacy. */
    createdBy?: string | null;
    /** Stored on the approval as requested_by; defaults to actor. */
    requestedBy?: string;
    signal?: AbortSignal;
    onEvent?: (event: import('../types/run').RunEvent) => void;
}

export interface PlanResult {
    goalId: number;
    project: string;
    runId: number;
    approvalId: number;
    approval: Approval;
    /** Pending agent approvals proposed by the lead, when any. */
    agentApprovalIds?: number[];
    summary: string;
    plan: LeadPlan;
    issues: Issue[];
}

export interface ApprovePlanInput {
    goalId: number;
    /** Person approving (user id or CLI label); recorded on the approval and issues. */
    actor?: string;
    note?: string;
}

export interface ApprovePlanResult {
    goalId: number;
    approvalId: number | null;
    approval: Approval | null;
    issues: Issue[];
}

/** Plan state shown on a goal detail (drafts and pending approval). */
export interface GoalPlanInfo {
    pendingApproval: Approval | null;
    drafts: Issue[];
}

export interface PlanService {
    /** Run the lead read-only in the main checkout, create draft issues and a pending plan approval. */
    planGoal(input: PlanGoalInput): Promise<PlanResult>;
    /** Move a goal's draft issues to todo, drop the `draft` label and approve pending plan approvals. */
    approvePlan(input: ApprovePlanInput): ApprovePlanResult;
}
