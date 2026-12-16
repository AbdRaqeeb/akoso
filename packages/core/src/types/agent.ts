/** Named agents: synced project agents, their pause state and heartbeat wake markers. */

import type { McpConfig, WakeTrigger } from '@akoso/config';
import type { Database } from '@akoso/db';
import type { ActivityRepository } from './activity';
import type { EventBus } from './events';
import type { Issue, IssueRepository } from './issue';
import type { RunRepository } from './run';

export type { McpServerConfig } from '@akoso/adapter-sdk';
export type { McpConfig, WakeTrigger };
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
    /** Extra MCP servers for this agent's runs; `akoso` itself is added by adapters. */
    mcp: McpConfig;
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
    mcp?: McpConfig;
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

export type AgentStore = { DB: Database };

export interface AgentReassignResult {
    from: string;
    to: string;
    count: number;
    keys: string[];
    issues: Issue[];
}

export interface AgentTerminateResult {
    agent: Agent;
    stoppedRuns: number;
    runIds: number[];
    pids: number[];
}

export interface AgentServiceInput {
    agents: AgentRepository;
    issues?: IssueRepository;
    runs?: RunRepository;
    activity?: ActivityRepository;
    bus?: EventBus;
    /** Used to build missing repositories for controls when not passed explicitly. */
    db?: Database;
}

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
    setPaused(project: AgentProject, name: string, paused: boolean, actor?: string | null): Agent;
    pauseAgent(project: AgentProject, name: string, actor?: string | null): Agent;
    resumeAgent(project: AgentProject, name: string, actor?: string | null): Agent;
    /** Move open issues assigned to one agent to another. */
    reassignAgent(project: AgentProject, from: string, to: string, actor?: string | null): AgentReassignResult;
    /** Stop the agent's live runs, release their issues and mark the agent paused. */
    terminateAgent(project: AgentProject, name: string, actor?: string | null): AgentTerminateResult;
}
