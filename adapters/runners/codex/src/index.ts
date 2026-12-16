/**
 * Codex CLI (`codex exec --json …`).
 *
 * Each stdout line is a JSONL event: `thread.started` (session), `item.*`
 * (agent messages, reasoning, command execution, file changes, MCP calls,
 * web searches, todo lists), `turn.completed` (token usage) and `turn.failed`
 * or `error` (classified failures). The command uses `--sandbox workspace-write`
 * and `--skip-git-repo-check`; resume runs through `codex exec resume <id>`.
 */

import { defineCliRunner, type ErrorKind, type RunnerEvent, toolSummary } from '@akoso/adapter-sdk';
import { runSync } from '@akoso/shared';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function classify(text: string): ErrorKind {
    if (/usage limit|quota|credit balance|insufficient[_ ]credits?|billing|exceeded your current quota/i.test(text)) {
        return 'quota';
    }
    if (/rate.?limit|too many requests|\b429\b|overloaded/i.test(text)) return 'rate_limit';
    if (/api key|unauthori[sz]ed|\b401\b|not logged in|please run .*login|authentication|login required/i.test(text)) {
        return 'auth';
    }
    if (/network|ECONN|ENOTFOUND|ETIMEDOUT|fetch failed|getaddrinfo|socket hang up/i.test(text)) return 'network';
    return 'other';
}

function seenSet(state: Record<string, unknown>, key: string): Set<string> {
    const existing = state[key];
    if (existing instanceof Set) return existing as Set<string>;
    const set = new Set<string>();
    state[key] = set;
    return set;
}

function resultSummary(item: Json): string {
    const result = obj(item.result);
    const content = arr(result.content);
    const parts: string[] = [];
    for (const raw of content) {
        const block = obj(raw);
        if (typeof block.text === 'string') parts.push(block.text);
        else if (typeof raw === 'string') parts.push(raw);
    }
    return parts.join('\n').trim();
}

export function parseCodexLine(line: string, state: Record<string, unknown> = {}): RunnerEvent[] {
    let o: Json;
    try {
        o = obj(JSON.parse(line));
    } catch {
        return [];
    }
    const type = str(o.type);
    const events: RunnerEvent[] = [];

    if (type === 'thread.started') {
        const sessionId = str(o.thread_id);
        if (sessionId && state.session !== sessionId) {
            state.session = sessionId;
            events.push({ type: 'session', sessionId });
        }
        return events;
    }
    if (type === 'turn.completed') {
        const usage = obj(o.usage);
        events.push({
            type: 'usage',
            usage: {
                inputTokens: num(usage.input_tokens),
                outputTokens: num(usage.output_tokens) + num(usage.reasoning_output_tokens),
                cacheTokens: num(usage.cached_input_tokens) + num(usage.cache_write_input_tokens),
                costUsd: num(o.total_cost_usd) || num(o.cost_usd),
            },
        });
        return events;
    }
    if (type === 'turn.failed') {
        const error = obj(o.error);
        const message = str(error.message) || 'Codex turn failed';
        events.push({ type: 'error', kind: classify(message), message: message.slice(0, 400) });
        return events;
    }
    if (type === 'error') {
        const message = str(o.message) || str(obj(o.error).message) || 'Codex reported an error';
        events.push({ type: 'error', kind: classify(message), message: message.slice(0, 400) });
        return events;
    }
    if (type !== 'item.started' && type !== 'item.updated' && type !== 'item.completed') return events;

    const item = obj(o.item);
    const kind = str(item.type);
    const phase = type.slice('item.'.length);
    const completed = phase === 'completed';

    if (kind === 'agent_message') {
        const text = str(item.text);
        if (completed && text.trim()) events.push({ type: 'text', text });
        return events;
    }
    if (kind === 'reasoning') {
        const text = str(item.text);
        if (completed && text.trim()) events.push({ type: 'thinking', text });
        return events;
    }
    if (kind === 'command_execution') {
        const command = str(item.command);
        const id = str(item.id) || command;
        const calls = seenSet(state, 'codexCalls');
        if (phase === 'started' || (phase === 'updated' && !calls.has(id))) {
            if (!calls.has(id)) {
                calls.add(id);
                events.push({
                    type: 'tool_call',
                    name: 'Bash',
                    summary: toolSummary('Bash', { command }),
                    input: { command },
                });
            }
        }
        if (completed) {
            if (!calls.has(id)) {
                calls.add(id);
                events.push({
                    type: 'tool_call',
                    name: 'Bash',
                    summary: toolSummary('Bash', { command }),
                    input: { command },
                });
            }
            const status = str(item.status);
            const exitCode = typeof item.exit_code === 'number' ? item.exit_code : undefined;
            const failed = status === 'failed' || status === 'declined' || (exitCode !== undefined && exitCode !== 0);
            const output = str(item.aggregated_output).trim();
            const summary = output ? output.slice(0, 300) : failed ? `exit ${exitCode ?? (status || 'failed')}` : 'ok';
            events.push({ type: 'tool_result', name: 'Bash', summary, isError: failed });
        }
        return events;
    }
    if (kind === 'file_change') {
        if (!completed) return events;
        const changes = arr(item.changes).map(obj);
        const paths = changes.map((change) => str(change.path)).filter(Boolean);
        const summary = paths.length ? `Edit ${paths.join(', ')}`.slice(0, 300) : 'Edit files';
        const status = str(item.status);
        const failed = status === 'failed';
        events.push({ type: 'tool_call', name: 'Edit', summary, input: { changes } });
        if (failed) {
            events.push({ type: 'tool_result', name: 'Edit', summary: 'patch failed', isError: true });
        }
        return events;
    }
    if (kind === 'mcp_tool_call') {
        const server = str(item.server);
        const tool = str(item.tool) || 'tool';
        const name = server ? `${server}.${tool}` : tool;
        const input = item.arguments ?? {};
        const id = str(item.id) || `${server}.${tool}`;
        const summary = (() => {
            const base = toolSummary(tool, input);
            return base === tool ? name : base;
        })();
        const calls = seenSet(state, 'codexCalls');
        if (phase === 'started' || (phase === 'updated' && !calls.has(id))) {
            if (!calls.has(id)) {
                calls.add(id);
                events.push({ type: 'tool_call', name, summary, input });
            }
        }
        if (completed) {
            if (!calls.has(id)) {
                calls.add(id);
                events.push({ type: 'tool_call', name, summary, input });
            }
            const error = obj(item.error);
            const status = str(item.status);
            const failed = status === 'failed' || Boolean(str(error.message));
            let resultText = str(error.message);
            if (!resultText && !failed) {
                resultText = resultSummary(item);
                if (resultText.length > 120) resultText = `${resultText.slice(0, 120)}…`;
            }
            events.push({ type: 'tool_result', name, summary: resultText || 'ok', isError: failed });
        }
        return events;
    }
    if (kind === 'web_search') {
        if (phase === 'started') {
            const query = str(item.query);
            events.push({
                type: 'tool_call',
                name: 'WebSearch',
                summary: toolSummary('WebSearch', { query }),
                input: { query },
            });
        }
        return events;
    }
    if (kind === 'todo_list') {
        if (completed) {
            events.push({
                type: 'tool_call',
                name: 'TodoWrite',
                summary: 'Plan updated',
                input: { items: arr(item.items) },
            });
        }
        return events;
    }
    if (kind === 'error' && completed) {
        const message = str(item.message) || 'Codex reported an error';
        if (str(item.severity) === 'warning') {
            events.push({ type: 'log', text: message });
        } else {
            events.push({ type: 'error', kind: classify(message), message: message.slice(0, 400) });
        }
    }
    return events;
}

export default defineCliRunner({
    id: 'codex',
    displayName: 'Codex CLI',
    capabilities: { resume: true, usage: true, streaming: true },
    skillsDir: '.codex/skills',
    command(req) {
        const args = ['exec', '--json', '--skip-git-repo-check', '-C', req.cwd, '--sandbox', 'workspace-write'];
        for (const dir of [req.artifactDir, ...req.extraDirs]) {
            if (dir) args.push('--add-dir', dir);
        }
        if (req.model) args.push('--model', req.model);
        if (req.resumeSession) args.push('resume', req.resumeSession, req.prompt);
        else args.push(req.prompt);
        return { bin: 'codex', args };
    },
    parseLine: parseCodexLine,
    async checkEnv() {
        const location = Bun.which('codex') ?? undefined;
        if (!location) {
            return {
                ok: false,
                problems: ['codex is not on PATH: install Codex CLI (https://github.com/openai/codex)'],
            };
        }
        const version = runSync(['codex', '--version'], { timeoutMs: 15_000 }).stdout.trim().split('\n')[0];
        return { ok: true, location, version, problems: [] };
    },
});
