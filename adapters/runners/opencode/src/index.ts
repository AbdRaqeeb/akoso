/**
 * OpenCode (`opencode run … --format json`).
 *
 * Each line is an event: `text`, `tool_use`/`tool` (with `part.state.input`),
 * `step_start`, `step_finish` (cost and tokens), `reasoning` and `error`.
 * The shape has moved between versions, so fields are read from both the
 * event and its `part`.
 */

import { join } from 'node:path';
import {
    akosoMcpInvocation,
    defineCliRunner,
    type ErrorKind,
    type ModelInfo,
    type RunnerEvent,
    type RunRequest,
    toolSummary,
    writeMcpConfigFile,
} from '@akoso/adapter-sdk';
import { run, runSync } from '@akoso/shared';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function classify(text: string): ErrorKind {
    if (/quota|credit|billing|usage limit|insufficient/i.test(text)) return 'quota';
    if (/rate.?limit|too many requests|429|overloaded/i.test(text)) return 'rate_limit';
    if (/api key|unauthori[sz]ed|401|auth/i.test(text)) return 'auth';
    if (/network|ECONN|ENOTFOUND|fetch failed/i.test(text)) return 'network';
    return 'other';
}

export function parseOpencodeLine(line: string, state: Record<string, unknown> = {}): RunnerEvent[] {
    let o: Json;
    try {
        o = obj(JSON.parse(line));
    } catch {
        return [];
    }
    const part = obj(o.part);
    const type = String(o.type ?? '');
    const partType = String(part.type ?? '');
    const events: RunnerEvent[] = [];

    const session = o.sessionID ?? part.sessionID;
    if (typeof session === 'string' && state.session !== session) {
        state.session = session;
        events.push({ type: 'session', sessionId: session });
    }

    if (type === 'text' || partType === 'text') {
        const text = part.text ?? o.text;
        if (typeof text === 'string' && text.trim()) events.push({ type: 'text', text });
    } else if (type === 'tool_use' || type === 'tool' || partType === 'tool') {
        const name = String(part.tool ?? o.tool ?? o.name ?? 'tool');
        const st = obj(part.state);
        let input = st.input ?? part.input ?? o.input ?? {};
        if (typeof input === 'string') input = { path: input };
        events.push({ type: 'tool_call', name, summary: toolSummary(name, input), input });
        if (st.status === 'error') {
            events.push({
                type: 'tool_result',
                name,
                summary: String(st.error ?? 'failed').slice(0, 300),
                isError: true,
            });
        }
    } else if (type === 'step_finish' || partType === 'step-finish') {
        const tokens = obj(part.tokens ?? o.tokens);
        const cache = obj(tokens.cache);
        events.push({
            type: 'usage',
            usage: {
                inputTokens: num(tokens.input),
                outputTokens: num(tokens.output) + num(tokens.reasoning),
                cacheTokens: num(cache.read) + num(cache.write),
                costUsd: num(part.cost ?? o.cost),
            },
        });
    } else if (type === 'reasoning' || partType === 'reasoning') {
        const text = part.text ?? o.text;
        events.push({ type: 'thinking', text: typeof text === 'string' ? text : '' });
    } else if (type === 'error') {
        const error = obj(o.error);
        const data = obj(error.data);
        const message = String(data.message ?? error.message ?? o.message ?? 'error');
        events.push({ type: 'error', kind: classify(message), message: message.slice(0, 400) });
    } else if (type !== 'step_start' && partType !== 'step-start') {
        const text = o.text ?? o.message;
        if (typeof text === 'string' && text.trim()) events.push({ type: 'log', text });
    }
    return events;
}

/** Parse `opencode models` output: one provider/model id per line. */
export function parseModels(stdout: string): ModelInfo[] {
    const seen = new Set<string>();
    const items: ModelInfo[] = [{ id: '', label: 'default (CLI)' }];
    for (const raw of stdout.split('\n')) {
        const id = raw.trim();
        if (!id || !id.includes('/') || id.includes(' ') || seen.has(id)) continue;
        seen.add(id);
        items.push({ id, label: id });
    }
    return items;
}

/** Write the per-run OpenCode config: agent MCP servers plus `akoso mcp`, and return its path. */
export function writeOpencodeMcpConfig(req: RunRequest): string {
    const path = join(req.artifactDir, 'akoso-opencode.json');
    const invocation = akosoMcpInvocation();
    const mcp: Record<
        string,
        { type: 'local'; command: string[]; environment: Record<string, string>; enabled: boolean }
    > = {};
    for (const [name, server] of Object.entries(req.mcp ?? {})) {
        if (name.toLowerCase() === 'akoso') continue;
        mcp[name] = {
            type: 'local',
            command: [server.command, ...(server.args ?? [])],
            environment: server.env ?? {},
            enabled: true,
        };
    }
    mcp.akoso = {
        type: 'local',
        command: [invocation.command, ...invocation.args],
        environment: req.env,
        enabled: true,
    };
    writeMcpConfigFile(path, { $schema: 'https://opencode.ai/config.json', mcp });
    return path;
}

let modelCache: { at: number; models: ModelInfo[] } | undefined;

export default defineCliRunner({
    id: 'opencode',
    displayName: 'OpenCode',
    capabilities: { resume: true, usage: true, streaming: true },
    skillsDir: '.opencode/skills',
    command(req) {
        const args = ['run', req.prompt, '--format', 'json', '--auto'];
        if (req.model) args.push('--model', req.model);
        if (req.resumeSession) args.push('--session', req.resumeSession);
        const configPath = writeOpencodeMcpConfig(req);
        return { bin: 'opencode', args, env: { OPENCODE_CONFIG: configPath } };
    },
    parseLine: parseOpencodeLine,
    async checkEnv() {
        const location = Bun.which('opencode') ?? undefined;
        if (!location) return { ok: false, problems: ['opencode is not on PATH: install it (https://opencode.ai)'] };
        const version = runSync(['opencode', '--version'], { timeoutMs: 15_000 }).stdout.trim().split('\n')[0];
        return { ok: true, location, version, problems: [] };
    },
    async listModels() {
        if (modelCache && Date.now() - modelCache.at < 300_000) return modelCache.models;
        const out = await run(['opencode', 'models'], { timeoutMs: 30_000 });
        const models = out.code === 0 ? parseModels(out.stdout) : [{ id: '', label: 'default (CLI)' }];
        modelCache = { at: Date.now(), models };
        return models;
    },
});
