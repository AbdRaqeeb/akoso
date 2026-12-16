/**
 * Stored runner sessions per agent and issue (T30): heartbeats, replies and
 * fix rounds resume the last usable session when it is fresh.
 */

import type { RunResult } from '@akoso/adapter-sdk';
import type { Database } from '@akoso/db';

export type AgentSessionStatus = 'usable' | 'failed';

export interface AgentSession {
    id: number;
    project: string;
    agent: string;
    /** Task/issue key, or '' for agent-wide sessions such as heartbeats. */
    issueKey: string;
    runner: string;
    model: string;
    sessionId: string;
    status: AgentSessionStatus;
    createdAt: string;
    updatedAt: string;
    lastUsedAt: string | null;
}

export interface AgentSessionSaveInput {
    project: string;
    agent: string;
    issueKey?: string | null;
    runner: string;
    model?: string | null;
    sessionId: string;
    /** Timestamp override for tests and callers with an injected clock. */
    at?: string;
}

export interface AgentSessionStore {
    DB: Database;
}

export interface AgentSessionRepository {
    get(project: string, agent: string, issueKey?: string | null): AgentSession | undefined;
    list(filter?: { project?: string; agent?: string }): AgentSession[];
    /** Insert or replace the session for project + agent + issue key. */
    save(input: AgentSessionSaveInput): AgentSession;
    touch(id: number, at?: string): AgentSession | undefined;
    markFailed(project: string, agent: string, issueKey?: string | null, at?: string): AgentSession | undefined;
    clear(project: string, agent: string, issueKey?: string | null): boolean;
    clearForAgent(project: string, agent: string): number;
    clearForProject(project: string): number;
}

export interface AgentSessionKey {
    project: string;
    agent: string;
    issueKey?: string | null;
}

export interface AgentSessionFreshnessInput {
    /** Project config limit in minutes; 0 or less means no stored session is fresh. */
    maxAgeMin: number;
    nowMs?: number;
    /** When given, a session stored for another runner/model is not fresh. */
    runner?: string;
    model?: string;
}

export interface AgentSessionResolveInput extends AgentSessionKey, AgentSessionFreshnessInput {
    runner: string;
}

export interface AgentSessionAttemptOutcome {
    result: RunResult;
    /** Session id observed in the run row or events for this attempt. */
    observedSessionId?: string;
}

export interface AgentSessionRunInput extends AgentSessionResolveInput {
    /** Whether this call is allowed to resume a stored session (fix rounds, replies, heartbeats). */
    resume: boolean;
    /** Runner capability `capabilities.resume`. */
    canResume: boolean;
    /** Compatibility fallback used only when no stored row exists (T18 run data). */
    fallbackSessionId?: string;
    /** Updated timestamp of fallbackSessionId in ms since epoch. */
    fallbackUpdatedMs?: number;
    signal?: AbortSignal;
    run: (resumeSession?: string) => Promise<AgentSessionAttemptOutcome>;
}

export interface AgentSessionRunOutcome {
    result: RunResult;
    /** The session id stored (or preserved) after a successful run. */
    sessionId?: string;
    saved?: AgentSession;
    /** True when a resumed attempt was made, even if it failed and fell back. */
    resumed: boolean;
    /** True when a resumed attempt failed and was retried fresh once. */
    fellBack: boolean;
    attempts: number;
}

export interface AgentSessionServiceInput {
    agentSessions: AgentSessionRepository;
    now?: () => number;
}

export interface AgentSessionService {
    get(project: string, agent: string, issueKey?: string | null): AgentSession | undefined;
    save(input: AgentSessionSaveInput): AgentSession;
    clear(project: string, agent: string, issueKey?: string | null): boolean;
    markFailed(project: string, agent: string, issueKey?: string | null): AgentSession | undefined;
    clearForAgent(project: string, agent: string): number;
    clearForProject(project: string): number;
    isFresh(session: AgentSession | undefined | null, opts: AgentSessionFreshnessInput): boolean;
    /** Get a usable, fresh session and touch its last_used_at; stale rows are cleared. */
    resolve(input: AgentSessionResolveInput): AgentSession | undefined;
    /** Run one session, resuming when allowed, falling back fresh once on a resumed failure. */
    runWithResume(input: AgentSessionRunInput): Promise<AgentSessionRunOutcome>;
}
