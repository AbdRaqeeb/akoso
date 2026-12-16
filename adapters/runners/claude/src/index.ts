/**
 * Claude Code (`claude -p … --output-format stream-json`).
 *
 * Stream lines are JSON objects: `system/init` (session and model),
 * `assistant` (text, thinking and tool_use blocks), `user` (tool results),
 * `result` (final text, cost, token usage) and `rate_limit_event`.
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    defineCliRunner,
    type ErrorKind,
    type ModelInfo,
    type RunnerEvent,
    type RunnerSessions,
    type RunRequest,
    toolSummary,
} from '@akoso/adapter-sdk';
import { runSync } from '@akoso/shared';
import { createClaudeSessions } from './sessions';

export { type ClaudeSessionsOptions, createClaudeSessions } from './sessions';

/** How to start `akoso mcp`: the compiled binary directly, or bun + the CLI entry from source. */
export function akosoMcpInvocation(): { command: string; args: string[] } {
    const exec = process.execPath;
    if (!/[\\/]bun(\.exe)?$/i.test(exec)) return { command: exec, args: ['mcp'] };
    const explicit = process.env.AKOSO_CLI_ENTRY?.trim();
    if (explicit) return { command: exec, args: [resolve(explicit), 'mcp'] };
    const argv1 = process.argv[1];
    if (argv1 && !argv1.startsWith('-') && /main\.(ts|js)$/i.test(argv1)) {
        return { command: exec, args: [resolve(argv1), 'mcp'] };
    }
    try {
        const local = fileURLToPath(new URL('../../../../apps/cli/src/main.ts', import.meta.url));
        if (existsSync(local)) return { command: exec, args: [local, 'mcp'] };
    } catch {
        // not running from the source tree
    }
    return { command: 'akoso', args: ['mcp'] };
}

/** Write the per-run MCP config pointing Claude at `akoso mcp`, and return its path. */
export function writeClaudeMcpConfig(req: RunRequest): string {
    const path = join(req.artifactDir, 'akoso-mcp.json');
    mkdirSync(req.artifactDir, { recursive: true });
    const invocation = akosoMcpInvocation();
    const config = {
        mcpServers: {
            akoso: {
                command: invocation.command,
                args: invocation.args,
                env: req.env,
            },
        },
    };
    writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`);
    return path;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** Model choices: CLI aliases plus current ids. `claude` has no listing command; any id can be typed. */
export const CLAUDE_MODELS: ModelInfo[] = [
    { id: '', label: 'default (CLI)' },
    { id: 'opus', label: 'opus (alias)' },
    { id: 'sonnet', label: 'sonnet (alias)' },
    { id: 'haiku', label: 'haiku (alias)' },
    { id: 'fable', label: 'fable (alias)' },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
    { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
    { id: 'claude-fable-5-2', label: 'Claude Fable 5.2' },
];

function classifyMessage(text: string): ErrorKind {
    if (/usage limit|limit reached|credit balance|quota|billing/i.test(text)) return 'quota';
    if (/rate.?limit|overloaded|429/i.test(text)) return 'rate_limit';
    if (/api key|log ?in|unauthori[sz]ed|401|authentication/i.test(text)) return 'auth';
    if (/network|ECONN|ENOTFOUND|timed out/i.test(text)) return 'network';
    return 'other';
}

export function parseClaudeLine(line: string): RunnerEvent[] {
    let o: Json;
    try {
        o = obj(JSON.parse(line));
    } catch {
        return [];
    }
    const type = o.type;
    if (type === 'system' && o.subtype === 'init') {
        return typeof o.session_id === 'string' ? [{ type: 'session', sessionId: o.session_id }] : [];
    }
    if (type === 'assistant') {
        const message = obj(o.message);
        const events: RunnerEvent[] = [];
        // Claude Code marks its own error notices (limits, auth) as a synthetic model.
        const synthetic = message.model === '<synthetic>';
        for (const raw of arr(message.content)) {
            const block = obj(raw);
            if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
                events.push(
                    synthetic
                        ? { type: 'error', kind: classifyMessage(block.text), message: block.text.slice(0, 400) }
                        : { type: 'text', text: block.text }
                );
            } else if (block.type === 'thinking' && typeof block.thinking === 'string') {
                events.push({ type: 'thinking', text: block.thinking });
            } else if (block.type === 'tool_use') {
                const name = typeof block.name === 'string' ? block.name : 'tool';
                events.push({ type: 'tool_call', name, summary: toolSummary(name, block.input), input: block.input });
            }
        }
        return events;
    }
    if (type === 'user') {
        const events: RunnerEvent[] = [];
        for (const raw of arr(obj(o.message).content)) {
            const block = obj(raw);
            if (block.type === 'tool_result' && block.is_error) {
                const content = block.content;
                const text = typeof content === 'string' ? content : JSON.stringify(content ?? '');
                events.push({ type: 'tool_result', summary: text.slice(0, 300), isError: true });
            }
        }
        return events;
    }
    if (type === 'rate_limit_event') {
        const info = obj(o.rate_limit_info);
        if ((info.status === 'rejected' || info.status === 'allowed_warning') && num(info.utilization) >= 1) {
            return [
                { type: 'error', kind: 'quota', message: 'usage limit reached; wait for the reset or switch models' },
            ];
        }
        return [];
    }
    if (type === 'result') {
        const usage = obj(o.usage);
        const events: RunnerEvent[] = [
            {
                type: 'usage',
                usage: {
                    inputTokens: num(usage.input_tokens),
                    outputTokens: num(usage.output_tokens),
                    cacheTokens: num(usage.cache_read_input_tokens) + num(usage.cache_creation_input_tokens),
                    costUsd: num(o.total_cost_usd) || num(o.cost_usd),
                },
            },
        ];
        const text = typeof o.result === 'string' ? o.result : '';
        if (o.is_error) {
            events.push({
                type: 'error',
                kind: classifyMessage(text),
                message: (text || 'Claude Code reported an error').slice(0, 400),
            });
        } else if (text.trim()) {
            events.push({ type: 'text', text });
        }
        return events;
    }
    if (type === 'error') {
        const error = o.error;
        const message = typeof error === 'string' ? error : String(obj(error).message ?? 'error');
        return [{ type: 'error', kind: classifyMessage(message), message: message.slice(0, 400) }];
    }
    return [];
}

const sessionsByEnvironment = new Map<string, RunnerSessions>();

export default defineCliRunner({
    id: 'claude',
    displayName: 'Claude Code',
    capabilities: { resume: true, usage: true, streaming: true, sessions: true },
    skillsDir: '.claude/skills',
    sessions() {
        // Keep the 15s caches while HOME/PATH stay the same; tests that point
        // HOME or PATH at fixtures get a fresh cache automatically.
        const key = [process.env.HOME ?? '', process.env.USERPROFILE ?? '', process.env.PATH ?? ''].join('\0');
        let instance = sessionsByEnvironment.get(key);
        if (!instance) {
            instance = createClaudeSessions();
            sessionsByEnvironment.set(key, instance);
        }
        return instance;
    },
    command(req) {
        const args = [
            '-p',
            req.prompt,
            '--output-format',
            'stream-json',
            '--verbose',
            '--dangerously-skip-permissions',
        ];
        for (const dir of [req.artifactDir, ...req.extraDirs]) args.push('--add-dir', dir);
        if (req.model) args.push('--model', req.model);
        if (req.resumeSession) args.push('--resume', req.resumeSession);
        args.push('--mcp-config', writeClaudeMcpConfig(req));
        return { bin: 'claude', args };
    },
    parseLine: (line) => parseClaudeLine(line),
    async checkEnv() {
        const location = Bun.which('claude') ?? undefined;
        if (!location) {
            return {
                ok: false,
                problems: ['claude is not on PATH: install Claude Code (https://claude.com/claude-code)'],
            };
        }
        const version = runSync(['claude', '--version'], { timeoutMs: 15_000 }).stdout.trim().split('\n')[0];
        return { ok: true, location, version, problems: [] };
    },
    listModels: async () => CLAUDE_MODELS,
});
