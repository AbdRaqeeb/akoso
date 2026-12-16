/** Named agents: synced project agents and their pause state. */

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
    instructions: string;
    paused: boolean;
    source: AgentSource;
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
    instructions: string;
    source: AgentSource;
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
    /** Replace the project's agents with `inputs`, preserving paused flags on existing rows. */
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
