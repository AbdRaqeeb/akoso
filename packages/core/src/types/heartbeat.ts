/**
 * Heartbeats (T23): a named agent wakes every N minutes and/or on assigned,
 * commented and approved events, gets a short prompt with its open assigned
 * issues, new comments and decisions, and acts through the agent tools.
 */

import type { ResolvedProject } from '@akoso/config';
import type { Database } from '@akoso/db';
import type { Agent, AgentWakeState, WakeTrigger } from './agent';
import type { Approval } from './approval';
import type { Comment } from './comment';
import type { EventBus } from './events';
import type { Issue } from './issue';
import type { Registry } from './registry';
import type { Run, RunEvent } from './run';

export type HeartbeatReason = 'heartbeat' | WakeTrigger;

export interface HeartbeatComment {
    issue: Issue;
    comment: Comment;
}

export interface HeartbeatContext {
    openIssues: Issue[];
    comments: HeartbeatComment[];
    decisions: Approval[];
    /** Highest comment/approval ids and open assigned issue ids at scan time. */
    maxCommentId: number;
    maxApprovalId: number;
    assignedIds: number[];
}

/** A wake that is due and can be claimed; `prompt` already contains the scanned context. */
export interface HeartbeatDue {
    project: ResolvedProject;
    agent: Agent;
    reasons: HeartbeatReason[];
    context: HeartbeatContext;
    prompt: string;
    /** Wake state the scan was based on (used as the CAS expectation at claim time). */
    state: AgentWakeState;
}

/** A claimed heartbeat wake with its new run row. */
export interface HeartbeatClaim {
    project: ResolvedProject;
    agent: Agent;
    run: Run;
    reasons: HeartbeatReason[];
    prompt: string;
}

export interface HeartbeatExecuteOptions {
    signal?: AbortSignal;
    onEvent?: (event: RunEvent) => void;
}

export interface HeartbeatServiceInput {
    db: Database;
    registry: Registry;
    bus?: EventBus;
    /** Per-project runs root; defaults to `<data>/runs/<project>`. */
    runsRoot?: string;
    /** T25 hook: return true to skip an agent that is over budget. */
    overBudget?: (agent: Agent, project: ResolvedProject) => boolean;
}

export interface HeartbeatService {
    /** Agents with a due heartbeat or wake trigger, in agent name order. */
    due(project: ResolvedProject, nowMs: number): HeartbeatDue[];
    /** Atomically advance markers and create the heartbeat run (one at a time per agent). */
    claim(due: HeartbeatDue, nowMs: number): HeartbeatClaim | null;
    /** Run the claimed wake through the agent's runner and finish the run row. */
    execute(claim: HeartbeatClaim, opts?: HeartbeatExecuteOptions): Promise<Run>;
}
