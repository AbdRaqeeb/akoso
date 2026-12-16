/** Named agents: synced project agents, their pause state and heartbeat wake markers. */

import type { WakeTrigger } from '@akoso/config';

export type { WakeTrigger };
export type AgentSource = 'file' | 'config';

export interface Agent {
    project: string;
    name: string;
    role: string;
    runner: string;
    model: string;
    skills: string[];
    manager: string | null;
    timeoutMin: number;
    /** Whole minutes between periodic heartbeats; 0 means off. */
    heartbeatMin: number;
    /** Events that wake the agent even between heartbeats. */
    wakeTriggers: WakeTrigger[];
    instructions: string;
    paused: boolean;
    source: AgentSource;
    /** Runtime markers used by the scheduler to fire each wake once. */
    lastHeartbeatAt: string | null;
    lastWakeAt: string | null;
    lastCommentId: number;
    lastApprovalId: number;
    lastAssignedIds: number[];
    createdAt: string;
    updatedAt: string;
}

export interface AgentSyncInput {
    name: string;
    role: string;
    runner: string;
    model: string;
    skills: string[];
    manager: string | null;
    timeoutMin: number;
    heartbeatMin: number;
    wakeTriggers: WakeTrigger[];
    instructions: string;
    source: AgentSource;
}

/** The wake markers copied on and off an agent row. */
export interface AgentWakeState {
    lastHeartbeatAt: string | null;
    lastWakeAt: string | null;
    lastCommentId: number;
    lastApprovalId: number;
    lastAssignedIds: number[];
}

export interface AgentWakeClaim {
    expected: AgentWakeState;
    next: AgentWakeState;
}

export interface AgentProject {
    name: string;
    path: string;
}

export type AgentStore = { DB: import('@akoso/db').Database };

export interface AgentRepository {
    list(project: string): Agent[];
    get(project: string, name: string): Agent | null;
    upsert(project: string, input: AgentSyncInput): Agent;
    setPaused(project: string, name: string, paused: boolean): Agent | null;
    /**
     * Advance wake markers only if they still match `expected` and the agent is
     * not paused. Returns false when another scheduler claimed the same wake.
     */
    markWoken(project: string, name: string, claim: AgentWakeClaim): boolean;
    /** Replace the project's agents with `inputs`, preserving paused flags and wake markers on existing rows. */
    sync(project: string, inputs: AgentSyncInput[]): Agent[];
}

export interface AgentService {
    /** Read `.akoso/agents/*.md` (plus legacy config fallback) into the database. */
    sync(project: AgentProject): Agent[];
    list(project: AgentProject): Agent[];
    get(project: AgentProject, name: string): Agent | null;
    /** The agent that fills a role when an issue has no explicit assignee. */
    forRole(project: AgentProject, role: string): Agent | undefined;
    setPaused(project: AgentProject, name: string, paused: boolean): Agent;
}
