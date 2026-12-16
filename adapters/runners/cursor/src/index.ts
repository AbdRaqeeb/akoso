/**
 * Cursor Agent (`cursor-agent -p … --output-format stream-json`).
 *
 * Stream lines are JSON objects: `system/init` (session and model),
 * `assistant` (text and optional thinking/tool_use blocks), `tool_call`
 * (`subtype: started|completed` with a `<name>ToolCall` payload),
 * `thinking`, `user`, `result` (final text, usage and error status) and
 * `error`. Also accepts a Claude-style `stream_event` text delta.
 */

import { defineCliRunner, type ErrorKind, type RunnerEvent, toolSummary, type Usage } from '@akoso/adapter-sdk';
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

const TOOL_NAMES: Record<string, string> = {
    readToolCall: 'Read',
    writeToolCall: 'Write',
    editToolCall: 'Edit',
    deleteToolCall: 'Edit',
    shellToolCall: 'Bash',
    grepToolCall: 'Grep',
    globToolCall: 'Glob',
    lsToolCall: 'List',
    webFetchToolCall: 'WebFetch',
    updateTodoToolCall: 'TodoWrite',
    taskToolCall: 'Task',
    createPlanToolCall: 'Plan',
    askQuestionToolCall: 'Ask',
};

function sessionIdOf(o: Json): string {
    for (const key of ['session_id', 'sessionId', 'chatId', 'chat_id', 'conversationId']) {
        const value = str(o[key]);
        if (value) return value;
    }
    return '';
}

function seenSet(state: Record<string, unknown>, key: string): Set<string> {
    const existing = state[key];
    if (existing instanceof Set) return existing as Set<string>;
    const set = new Set<string>();
    state[key] = set;
    return set;
}

function summaryFor(name: string, input: Json): string {
    const base = toolSummary(name, input);
    if (base !== name) return base;
    const detail = str(input.path) || str(input.file_path) || str(input.dir) || str(input.query);
    return detail ? `${name} ${detail}`.slice(0, 300) : name;
}

function resultText(value: unknown): string {
    if (typeof value === 'string') return value;
    const data = obj(value);
    for (const key of ['content', 'stdout', 'output', 'text', 'message']) {
        const text = str(data[key]);
        if (text) return text;
    }
    const success = obj(data.success);
    for (const key of ['content', 'stdout', 'output', 'text', 'message', 'path']) {
        const text = str(success[key]);
        if (text) return text;
    }
    return '';
}

function textBlocks(content: unknown): { text: RunnerEvent[]; thinking: RunnerEvent[] } {
    const text: RunnerEvent[] = [];
    const thinking: RunnerEvent[] = [];
    if (typeof content === 'string') {
        if (content.trim()) text.push({ type: 'text', text: content });
        return { text, thinking };
    }
    for (const raw of arr(content)) {
        const block = obj(raw);
        const type = str(block.type);
        if (type === 'text' && typeof block.text === 'string' && block.text.trim()) {
            text.push({ type: 'text', text: block.text });
        } else if ((type === 'thinking' || type === 'reasoning') && typeof block.text === 'string') {
            thinking.push({ type: 'thinking', text: block.text });
        } else if (type === 'thinking' && typeof block.thinking === 'string') {
            thinking.push({ type: 'thinking', text: block.thinking });
        } else if (type === 'tool_use') {
            const name = str(block.name) || 'tool';
            const input = block.input ?? {};
            text.push({ type: 'tool_call', name, summary: summaryFor(name, input as Json), input });
        }
    }
    return { text, thinking };
}

export function parseCursorLine(line: string, state: Record<string, unknown> = {}): RunnerEvent[] {
    let o: Json;
    try {
        o = obj(JSON.parse(line));
    } catch {
        return [];
    }
    const type = str(o.type);
    const events: RunnerEvent[] = [];

    const sessionId = sessionIdOf(o);
    if (sessionId && state.session !== sessionId) {
        state.session = sessionId;
        events.push({ type: 'session', sessionId });
    }

    if (type === 'system') {
        const model = str(o.model);
        if (model) state.cursorModel = model;
        return events;
    }
    if (type === 'assistant') {
        const message = obj(o.message);
        if (str(message.model)) state.cursorModel = str(message.model);
        const blocks = textBlocks(message.content ?? o.content);
        events.push(...blocks.text, ...blocks.thinking);
        return events;
    }
    if (type === 'thinking') {
        const text = str(o.text) || str(o.content);
        if (text) events.push({ type: 'thinking', text });
        return events;
    }
    if (type === 'user') {
        for (const raw of arr(obj(o.message).content)) {
            const block = obj(raw);
            if (str(block.type) !== 'tool_result') continue;
            const content = block.content;
            const summary =
                typeof content === 'string' ? content : content === undefined ? 'ok' : JSON.stringify(content);
            events.push({
                type: 'tool_result',
                summary: summary.slice(0, 300),
                isError: block.is_error === true,
            });
        }
        return events;
    }
    if (type === 'stream_event') {
        const delta = obj(obj(o.event).delta);
        const text = str(delta.text);
        if (str(delta.type) === 'text_delta' && text) events.push({ type: 'text', text });
        return events;
    }
    if (type === 'tool_call') {
        const raw = obj(o.tool_call);
        const payloadKey = Object.keys(raw).find((key) => key.endsWith('ToolCall')) ?? '';
        const payload = payloadKey ? obj(raw[payloadKey]) : {};
        let name = '';
        let input: unknown = {};
        if (payloadKey) {
            const inputData = obj(payload.args ?? payload.arguments);
            input = inputData;
            if (payloadKey === 'mcpToolCall') {
                const server = str(inputData.server) || str(payload.server);
                const tool = str(inputData.tool) || str(inputData.toolName) || str(payload.tool) || 'tool';
                name = server ? `${server}.${tool}` : tool;
            } else {
                name = TOOL_NAMES[payloadKey] ?? (payloadKey.replace(/ToolCall$/, '') || 'tool');
            }
        } else {
            name = str(raw.name) || str(o.name) || str(raw.tool) || 'tool';
            input = raw.args ?? raw.input ?? raw.arguments ?? o.input ?? {};
        }
        const inputObject = obj(input);
        const callId = str(o.call_id) || str(o.callId) || str(payload.id) || `${name}:${JSON.stringify(inputObject)}`;
        const calls = seenSet(state, 'cursorCalls');
        const subtype = str(o.subtype);
        const emitCall = () => {
            if (calls.has(callId)) return;
            calls.add(callId);
            events.push({ type: 'tool_call', name, summary: summaryFor(name, inputObject), input });
        };
        if (subtype === 'completed' || subtype === 'failed' || subtype === 'error') {
            emitCall();
            const result = obj(payload.result ?? o.result);
            const error = obj(result.error ?? payload.error ?? o.error);
            const errorMessage = str(error.message) || str(error.type);
            const failed = subtype !== 'completed' || Boolean(errorMessage) || result.success === false;
            const summary = failed ? errorMessage || 'tool failed' : resultText(payload.result ?? o.result) || 'ok';
            events.push({ type: 'tool_result', name, summary: summary.slice(0, 300), isError: failed });
        } else {
            emitCall();
        }
        return events;
    }
    if (type === 'result') {
        const usage = obj(o.usage);
        if (o.usage && typeof o.usage === 'object' && !Array.isArray(o.usage)) {
            const model = str(usage.model) || str(o.model) || str(state.cursorModel);
            const part: Partial<Usage> = {
                inputTokens: num(usage.inputTokens) || num(usage.input_tokens),
                outputTokens: num(usage.outputTokens) || num(usage.output_tokens),
                cacheTokens:
                    num(usage.cacheReadTokens) +
                    num(usage.cacheWriteTokens) +
                    num(usage.cache_read_input_tokens) +
                    num(usage.cache_creation_input_tokens),
                costUsd:
                    num(usage.costUsd) ||
                    num(usage.cost_usd) ||
                    num(o.total_cost_usd) ||
                    num(o.totalCostUsd) ||
                    num(o.cost_usd),
            };
            if (model) part.model = model;
            events.push({ type: 'usage', usage: part });
        }
        const error = obj(o.error);
        const errorMessage = str(error.message) || (typeof o.error === 'string' ? o.error : '');
        const failed = o.is_error === true || o.isError === true || str(o.subtype) === 'error' || Boolean(errorMessage);
        if (failed) {
            const message = errorMessage || str(o.result) || 'Cursor Agent reported an error';
            events.push({ type: 'error', kind: classify(message), message: message.slice(0, 400) });
        } else {
            const text = str(o.result);
            if (text.trim()) events.push({ type: 'text', text });
        }
        return events;
    }
    if (type === 'error') {
        const error = o.error;
        const message =
            str(o.message) ||
            str(obj(error).message) ||
            (typeof error === 'string' ? error : '') ||
            'Cursor Agent error';
        events.push({ type: 'error', kind: classify(message), message: message.slice(0, 400) });
        return events;
    }
    return events;
}

export default defineCliRunner({
    id: 'cursor',
    displayName: 'Cursor Agent',
    capabilities: { resume: true, usage: true, streaming: true },
    skillsDir: '.cursor/skills',
    command(req) {
        const args = ['-p', req.prompt, '--output-format', 'stream-json', '--yolo', '--trust'];
        if (req.model) args.push('--model', req.model);
        if (req.resumeSession) args.push('--resume', req.resumeSession);
        return { bin: 'cursor-agent', args };
    },
    parseLine: parseCursorLine,
    async checkEnv() {
        const location = Bun.which('cursor-agent') ?? undefined;
        if (!location) {
            return {
                ok: false,
                problems: ['cursor-agent is not on PATH: install Cursor CLI (https://cursor.com/cli)'],
            };
        }
        const version = runSync(['cursor-agent', '--version'], { timeoutMs: 15_000 }).stdout.trim().split('\n')[0];
        return { ok: true, location, version, problems: [] };
    },
});
