import type { AgentRole, McpConfig, RunnerAdapter, RunnerEvent, RunResult } from '@akoso/adapter-sdk';
import type { Database } from '@akoso/db';
import type { HostOptions } from '../runner-host';

export type EventKind = 'start' | 'say' | 'tool' | 'warn' | 'done' | 'exit' | 'log';

export interface RunEvent {
    ts: string;
    actor: string;
    kind: EventKind;
    text: string;
    detail?: unknown;
}

export interface Run {
    id: number;
    project: string;
    /** Task issue key, or empty for non-task runs such as heartbeats. */
    task: string;
    /** `task` (default) or `heartbeat` (T23). */
    kind: string;
    /** Named agent for heartbeat runs. */
    agent: string | null;
    issueId: number | null;
    createdBy: string | null;
    state: string;
    step: string | null;
    branch: string | null;
    worktree: string | null;
    artifactDir: string | null;
    costUsd: number;
    data: Record<string, unknown>;
    startedAt: string;
    updatedAt: string;
    finishedAt: string | null;
}

export interface RunCreate {
    project: string;
    task: string;
    kind?: string;
    agent?: string | null;
    issueId?: number | null;
    createdBy?: string | null;
    state: string;
    step?: string;
    branch?: string;
    worktree?: string;
    artifactDir?: string;
    data?: Record<string, unknown>;
    /** Historical timestamps and cost; live runs use the defaults. */
    costUsd?: number;
    startedAt?: string;
    updatedAt?: string;
    finishedAt?: string | null;
}

export interface RunUpdate {
    state?: string;
    step?: string | null;
    artifactDir?: string;
    data?: Record<string, unknown>;
    finished?: boolean;
}

/** Replace a run row with historical values (used when re-importing history). */
export interface RunHistory {
    state: string;
    step?: string | null;
    data?: Record<string, unknown>;
    costUsd?: number;
    startedAt: string;
    updatedAt: string;
    finishedAt?: string | null;
}

export interface RunRepository {
    create(input: RunCreate): Run;
    get(id: number): Run | undefined;
    list(filter?: {
        project?: string;
        projects?: string[];
        task?: string;
        kind?: string;
        agent?: string;
        limit?: number;
    }): Run[];
    /** Every run row, oldest first (maintenance/pruning). */
    listAll(): Run[];
    /** The newest task run for every task in a project (heartbeat runs excluded). */
    latestPerTask(project: string): Run[];
    /** Heartbeat runs that have not reached a terminal state, optionally for one agent across projects. */
    activeHeartbeats(agent?: string): Run[];
    update(id: number, patch: RunUpdate): Run;
    /** Atomically update a run only when it is still in `expectedState`. */
    updateIfState(id: number, expectedState: string, patch: RunUpdate): Run | undefined;
    replaceHistory(id: number, input: RunHistory): Run;
}

export type RunStore = { DB: Database };

export interface AgentSessionInput {
    run: Pick<Run, 'id' | 'project' | 'task' | 'kind'>;
    role: AgentRole;
    /** Named agent acting in this session (defaults to the role name for the cost row). */
    agent?: string;
    /** Skill names from the agent's skills[] to sync into `cwd` for this session. */
    skills?: string[];
    /** Main checkout holding `.akoso/skills` (defaults to `cwd`). */
    projectPath?: string;
    runner: RunnerAdapter;
    model?: string;
    prompt: string;
    cwd: string;
    artifactDir: string;
    extraDirs?: string[];
    timeoutMs: number;
    env?: Record<string, string>;
    /** Agent MCP servers (may reference `${secret:NAME}`); resolved from project secrets at spawn. */
    mcp?: McpConfig;
    resumeSession?: string;
    signal?: AbortSignal;
    host?: HostOptions;
    onEvent?: (event: RunEvent) => void;
}

export interface RunService extends RunRepository {
    recordCost(
        run: Pick<Run, 'id' | 'project' | 'task'>,
        entry: { agent: string; runner: string; model?: string; result: Pick<RunResult, 'usage'> }
    ): void;
    appendEvent(artifactDir: string, event: Omit<RunEvent, 'ts'> & { ts?: string }): RunEvent;
    readEvents(artifactDir: string, after?: number): RunEvent[];
    eventText(text: string): string;
    toRunEvent(actor: string, event: RunnerEvent): Omit<RunEvent, 'ts'> | undefined;
    runAgentSession(db: Database, session: AgentSessionInput): Promise<RunResult>;
}

export type { AgentRole };
