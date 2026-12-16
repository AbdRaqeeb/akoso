/**
 * Runner adapters connect Akoso to an agent: a CLI (Claude Code, OpenCode,
 * Codex, Gemini, Cursor), a script, or an HTTP service.
 *
 * Two ways to write one:
 * - `defineCliRunner`: say how to build the command line and how to read each
 *   output line. Core spawns the process (login shell, env script, timeout,
 *   killing the process tree, logging), so the adapter stays small.
 * - `defineRunner`: implement `start()` yourself (HTTP services, in-process
 *   fakes such as the mock runner).
 */

export type AgentRole = 'builder' | 'verifier' | 'researcher' | 'lead' | (string & {});

export interface EnvCheck {
    ok: boolean;
    /** Resolved binary or endpoint, shown by `akoso doctor`. */
    location?: string;
    version?: string;
    /** Plain-language problems with the fix, e.g. "claude not on PATH: npm i -g @anthropic-ai/claude-code". */
    problems: string[];
}

export interface ModelInfo {
    id: string;
    label?: string;
}

/** One MCP server a runner should expose to the agent for this run. */
export interface McpServerConfig {
    command: string;
    args?: string[];
    env?: Record<string, string>;
}

export type McpConfig = Record<string, McpServerConfig>;

export interface RunRequest {
    role: AgentRole;
    prompt: string;
    /** Where the agent works: the task's worktree. */
    cwd: string;
    /** Folder for this run's logs and artifacts; the agent may read and write it. */
    artifactDir: string;
    /** Extra folders the agent may touch (the main repo, for example). */
    extraDirs: string[];
    model?: string;
    timeoutMs: number;
    env: Record<string, string>;
    /** Extra MCP servers for this run (reserved `akoso` is always added by the runner). */
    mcp?: McpConfig;
    /** Continue an earlier session, when the adapter supports it. */
    resumeSession?: string;
    signal?: AbortSignal;
    project: string;
    task: string;
    runId: number;
}

export type ErrorKind = 'quota' | 'rate_limit' | 'network' | 'auth' | 'timeout' | 'stopped' | 'missing_cli' | 'other';

export interface Usage {
    inputTokens: number;
    outputTokens: number;
    cacheTokens: number;
    costUsd: number;
    model?: string;
}

export type RunnerEvent =
    | { type: 'session'; sessionId: string }
    | { type: 'text'; text: string }
    | { type: 'thinking'; text: string }
    | { type: 'tool_call'; name: string; summary: string; input?: unknown }
    | { type: 'tool_result'; name?: string; summary: string; isError?: boolean }
    | { type: 'ask'; question: string }
    | { type: 'usage'; usage: Partial<Usage> }
    | { type: 'error'; kind: ErrorKind; message: string }
    | { type: 'log'; text: string };

export interface RunResult {
    ok: boolean;
    exitCode: number;
    /** The agent's last message, if any. */
    finalText: string;
    sessionId?: string;
    usage: Usage;
    error?: { kind: ErrorKind; message: string };
}

export interface RunnerHandle {
    events: AsyncIterable<RunnerEvent>;
    result: Promise<RunResult>;
    stop(): void;
}

export interface RunnerCapabilities {
    /** Can continue a session across runs and heartbeats. */
    resume: boolean;
    /** Reports token usage and cost. */
    usage: boolean;
    /** Streams tool calls as they happen. */
    streaming: boolean;
    /** Can list live sessions started outside Akoso and read their transcripts (read-only). */
    sessions?: boolean;
}

export interface ExternalSession {
    id: string;
    name: string;
    pid: number | null;
    kind: string;
    status: string;
    busy: boolean;
    live: boolean;
    cwd: string;
    branch: string;
    model: string;
    started: string | null;
    updated: string | null;
    tokensIn: number;
    tokensOut: number;
    cacheRead: number;
    lastText: string;
    lastTool: string;
    /** Transcript file on the local machine, if one was found. */
    file?: string;
}

export interface ExternalSessionEvent {
    ts: string;
    role: 'user' | 'assistant' | 'tool' | (string & {});
    text: string;
}

export interface ExternalSessionDetail extends ExternalSession {
    events: ExternalSessionEvent[];
}

/** Read-only view of an agent's sessions discovered on this machine. */
export interface RunnerSessions {
    list(): Promise<ExternalSession[]>;
    detail(id: string): Promise<ExternalSessionDetail | null>;
}

interface RunnerBase {
    kind: 'runner';
    id: string;
    displayName: string;
    capabilities: RunnerCapabilities;
    checkEnv(): Promise<EnvCheck>;
    listModels?(): Promise<ModelInfo[]>;
    /** Optional capability: sessions the CLI runs outside Akoso. Never attach or control them. */
    sessions?(): RunnerSessions;
    /** Folder relative to the working directory where the agent reads skills (e.g. `.claude/skills`). */
    skillsDir?: string;
}

export interface CustomRunner extends RunnerBase {
    mode: 'custom';
    start(req: RunRequest): RunnerHandle;
}

export interface CliRunner extends RunnerBase {
    mode: 'cli';
    /** Executable and arguments, without shell quoting. */
    command(req: RunRequest): { bin: string; args: string[]; env?: Record<string, string> };
    /** Turn one line of stdout/stderr into events. Unknown lines become `log` events if this returns []. */
    parseLine(line: string, state: Record<string, unknown>): RunnerEvent[];
    /** Optional: classify a failed exit from the tail of the output (quota, auth, …). */
    classifyFailure?(outputTail: string): { kind: ErrorKind; message: string } | undefined;
}

export type RunnerAdapter = CustomRunner | CliRunner;

export function defineRunner(spec: Omit<CustomRunner, 'kind' | 'mode'>): CustomRunner {
    return { kind: 'runner', mode: 'custom', ...spec };
}

export function defineCliRunner(spec: Omit<CliRunner, 'kind' | 'mode'>): CliRunner {
    return { kind: 'runner', mode: 'cli', ...spec };
}

export const emptyUsage = (): Usage => ({ inputTokens: 0, outputTokens: 0, cacheTokens: 0, costUsd: 0 });

/** Add a usage event into a running total. */
export function addUsage(total: Usage, part: Partial<Usage>): Usage {
    return {
        inputTokens: total.inputTokens + (part.inputTokens ?? 0),
        outputTokens: total.outputTokens + (part.outputTokens ?? 0),
        cacheTokens: total.cacheTokens + (part.cacheTokens ?? 0),
        costUsd: total.costUsd + (part.costUsd ?? 0),
        model: part.model ?? total.model,
    };
}
