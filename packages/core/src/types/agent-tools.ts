import type { Database } from '@akoso/db';
import type { Comment } from './comment';
import type { EventBus } from './events';
import type { Issue } from './issue';
import type { Run } from './run';

/** Environment used to locate the run an agent tool call belongs to. */
export type AgentToolEnv = Record<string, string | undefined>;

export interface AgentToolsOptions {
    DB: Database;
    env?: AgentToolEnv;
    bus?: EventBus;
}

/** The run context an agent tool call acts on, resolved from AKOSO_* env vars. */
export interface AgentContext {
    project: string;
    task: string;
    runId: number;
    /** Name used for created_by and comment author attribution. */
    agent: string;
    run: Run;
}

export interface AgentNewIssueInput {
    title: string;
    body?: string;
    /** Keys the new issue is blocked by (repeatable). */
    blocks?: string[];
    labels?: string[];
}

export interface AgentAskResult {
    comment: Comment;
    run: Run;
}

/**
 * Tools an agent can call from inside a run: file a follow-up issue, comment
 * on its own thread, add a blocker, or ask a person a question (which pauses
 * the run). The CLI and the MCP server both call these.
 */
export interface AgentTools {
    context(): AgentContext;
    newIssue(input: AgentNewIssueInput): Issue;
    comment(text: string): Comment;
    block(key: string): Issue;
    ask(question: string): AgentAskResult;
}
