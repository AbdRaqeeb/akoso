/**
 * Gemini CLI (`gemini --output-format stream-json …`).
 *
 * Stream events are `init` (session and model), `message` (assistant text,
 * usually `delta: true` chunks), `tool_use`, `tool_result`, `error` and
 * `result` (aggregated token stats and final status). Assistant chunks are
 * accumulated so the `result` line can repeat the complete final answer:
 * the runner host keeps the last text event as the final message.
 */

import { defineCliRunner, type ErrorKind, type RunnerEvent, toolSummary, type Usage } from '@akoso/adapter-sdk';
import { runSync } from '@akoso/shared';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function classify(text: string): ErrorKind {
    if (/usage limit|quota|credit balance|insufficient[_ ]credits?|billing|exceeded your current quota/i.test(text)) {
        return 'quota';
    }
    if (/rate.?limit|too many requests|\b429\b|overloaded|resource_exhausted/i.test(text)) return 'rate_limit';
    if (/api key|unauthori[sz]ed|\b401\b|not logged in|please run .*login|authentication|login required/i.test(text)) {
        return 'auth';
    }
    if (/network|ECONN|ENOTFOUND|ETIMEDOUT|fetch failed|getaddrinfo|socket hang up/i.test(text)) return 'network';
    return 'other';
}

function toolNames(state: Record<string, unknown>): Record<string, string> {
    const existing = state.geminiTools;
    if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
        return existing as Record<string, string>;
    }
    const names: Record<string, string> = {};
    state.geminiTools = names;
    return names;
}

export function parseGeminiLine(line: string, state: Record<string, unknown> = {}): RunnerEvent[] {
    let o: Json;
    try {
        o = obj(JSON.parse(line));
    } catch {
        return [];
    }
    const type = str(o.type);
    const events: RunnerEvent[] = [];

    if (type === 'init') {
        const sessionId = str(o.session_id) || str(o.sessionId);
        if (sessionId && state.session !== sessionId) {
            state.session = sessionId;
            events.push({ type: 'session', sessionId });
        }
        const model = str(o.model);
        if (model) state.geminiModel = model;
        return events;
    }
    if (type === 'message') {
        if (str(o.role) !== 'assistant') return events;
        const content = str(o.content);
        if (!content) return events;
        const delta = o.delta === true;
        const prior = str(state.geminiText);
        state.geminiText = delta ? `${prior}${content}` : content;
        state.geminiDelta = delta;
        state.geminiLast = content;
        if (content.trim()) events.push({ type: 'text', text: content });
        return events;
    }
    if (type === 'tool_use') {
        const name = str(o.tool_name) || str(o.name) || 'tool';
        const id = str(o.tool_id) || str(o.id);
        const parameters = obj(o.parameters ?? o.input);
        if (id) toolNames(state)[id] = name;
        events.push({ type: 'tool_call', name, summary: toolSummary(name, parameters), input: parameters });
        return events;
    }
    if (type === 'tool_result') {
        const id = str(o.tool_id) || str(o.id);
        const name = (id ? toolNames(state)[id] : undefined) ?? str(o.tool_name) ?? '';
        const status = str(o.status);
        const error = obj(o.error);
        const errorMessage = str(error.message);
        const failed = status === 'error' || Boolean(errorMessage);
        const output = str(o.output);
        const summary = failed ? errorMessage || output || 'tool failed' : output || 'ok';
        events.push({
            type: 'tool_result',
            ...(name ? { name } : {}),
            summary: summary.slice(0, 300),
            isError: failed,
        });
        return events;
    }
    if (type === 'error') {
        const message = str(o.message) || 'Gemini reported an error';
        if (str(o.severity) === 'warning') {
            events.push({ type: 'log', text: message });
        } else {
            events.push({ type: 'error', kind: classify(message), message: message.slice(0, 400) });
        }
        return events;
    }
    if (type === 'result') {
        if (o.stats && typeof o.stats === 'object' && !Array.isArray(o.stats)) {
            const stats = obj(o.stats);
            const models = obj(stats.models);
            const model = str(state.geminiModel) || Object.keys(models)[0] || str(stats.model);
            const usage: Partial<Usage> = {
                inputTokens: num(stats.input_tokens),
                outputTokens: num(stats.output_tokens),
                cacheTokens: num(stats.cached),
                costUsd: num(o.total_cost_usd) || num(o.cost_usd),
            };
            if (model) usage.model = model;
            events.push({ type: 'usage', usage });
        }
        const error = obj(o.error);
        const errorMessage = str(error.message);
        if (str(o.status) === 'error' || o.is_error === true || errorMessage) {
            const message = errorMessage || str(o.message) || 'Gemini reported an error';
            events.push({ type: 'error', kind: classify(message), message: message.slice(0, 400) });
        } else {
            const full = str(state.geminiText);
            // Delta chunks were streamed individually; repeat the complete answer last.
            if (full.trim() && state.geminiDelta === true && full !== str(state.geminiLast)) {
                events.push({ type: 'text', text: full });
            }
        }
        return events;
    }
    return events;
}

export default defineCliRunner({
    id: 'gemini',
    displayName: 'Gemini CLI',
    capabilities: { resume: true, usage: true, streaming: true },
    skillsDir: '.gemini/skills',
    command(req) {
        const args = [
            '--output-format',
            'stream-json',
            '--prompt',
            req.prompt,
            '--approval-mode',
            'yolo',
            '--skip-trust',
        ];
        for (const dir of [req.artifactDir, ...req.extraDirs]) {
            if (dir) args.push('--include-directories', dir);
        }
        if (req.model) args.push('--model', req.model);
        if (req.resumeSession) args.push('--resume', req.resumeSession);
        return { bin: 'gemini', args };
    },
    parseLine: parseGeminiLine,
    async checkEnv() {
        const location = Bun.which('gemini') ?? undefined;
        if (!location) {
            return {
                ok: false,
                problems: ['gemini is not on PATH: install Gemini CLI (https://github.com/google-gemini/gemini-cli)'],
            };
        }
        const version = runSync(['gemini', '--version'], { timeoutMs: 15_000 }).stdout.trim().split('\n')[0];
        return { ok: true, location, version, problems: [] };
    },
});
