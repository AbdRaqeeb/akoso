/**
 * HTTP runner: POST the prompt as JSON to `AKOSO_HTTP_URL` and read a
 * server-sent event stream back. Each event's `data` is either a RunnerEvent
 * JSON object (`session`, `text`, `thinking`, `tool_call`, `tool_result`,
 * `ask`, `usage`, `error`, `log`, or `result`/`done`) or plain text, which
 * becomes a text event. `AKOSO_HTTP_TOKEN` is sent as a bearer token.
 */

import {
    addUsage,
    defineRunner,
    type ErrorKind,
    emptyUsage,
    newEventChannel,
    type RunnerEvent,
    type RunRequest,
    type RunResult,
    toolSummary,
    type Usage,
} from '@akoso/adapter-sdk';
import { newSseParser, parseSseText } from './sse';

export { newSseParser, parseSseText, type SseEvent, type SseParser } from './sse';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

const ERROR_KINDS = new Set<ErrorKind>([
    'quota',
    'rate_limit',
    'network',
    'auth',
    'timeout',
    'stopped',
    'missing_cli',
    'other',
]);

function asErrorKind(value: string): ErrorKind | undefined {
    return ERROR_KINDS.has(value as ErrorKind) ? (value as ErrorKind) : undefined;
}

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

function numberField(source: Json, keys: string[]): number {
    for (const key of keys) {
        const value = source[key];
        if (typeof value === 'number' && Number.isFinite(value)) return value;
    }
    return 0;
}

function stringField(source: Json, keys: string[]): string {
    for (const key of keys) {
        const value = source[key];
        if (typeof value === 'string' && value) return value;
    }
    return '';
}

function usageFrom(o: Json): RunnerEvent {
    const source = o.usage && typeof o.usage === 'object' && !Array.isArray(o.usage) ? obj(o.usage) : o;
    const cache =
        numberField(source, ['cacheTokens', 'cache_tokens', 'cachedTokens', 'cached_tokens']) ||
        numberField(source, ['cacheReadTokens', 'cache_read_input_tokens']) +
            numberField(source, ['cacheWriteTokens', 'cache_creation_input_tokens']);
    const usage: Partial<Usage> = {
        inputTokens: numberField(source, ['inputTokens', 'input_tokens']),
        outputTokens: numberField(source, ['outputTokens', 'output_tokens']),
        cacheTokens: cache,
        costUsd: numberField(source, ['costUsd', 'cost_usd', 'total_cost_usd', 'totalCostUsd']),
    };
    const model = stringField(source, ['model']) || stringField(o, ['model']);
    if (model) usage.model = model;
    return { type: 'usage', usage };
}

/** Turn one SSE data payload into runner events. */
export function mapHttpPayload(
    data: string,
    eventName: string | undefined = undefined,
    state: Record<string, unknown> = {}
): RunnerEvent[] {
    const text = data.trim();
    if (!text || text === '[DONE]') return [];

    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        parsed = undefined;
    }
    if (parsed === undefined || parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        if (typeof parsed === 'string') {
            const value = parsed.trim();
            return value ? [{ type: 'text', text: value }] : [];
        }
        if (eventName === 'error') {
            return [{ type: 'error', kind: classify(text), message: text.slice(0, 400) }];
        }
        if (eventName === 'thinking') return [{ type: 'thinking', text }];
        if (eventName === 'log') return [{ type: 'log', text }];
        return [{ type: 'text', text }];
    }

    const o = parsed as Json;
    let type = str(o.type);
    if (!type && eventName) type = eventName;
    if (!type) {
        const plain = str(o.text) || str(o.delta) || str(o.content);
        return plain ? [{ type: 'text', text: plain }] : [];
    }

    if (type === 'session') {
        const sessionId = stringField(o, ['sessionId', 'session_id', 'id']);
        if (!sessionId) return [];
        if (state.session !== sessionId) state.session = sessionId;
        return [{ type: 'session', sessionId }];
    }
    if (type === 'text' || type === 'message' || type === 'delta') {
        const value = stringField(o, ['text', 'content', 'delta', 'message']);
        return value ? [{ type: 'text', text: value }] : [];
    }
    if (type === 'thinking') {
        const value = stringField(o, ['text', 'thinking', 'content']);
        return value ? [{ type: 'thinking', text: value }] : [];
    }
    if (type === 'log') {
        const value = stringField(o, ['text', 'message', 'content']);
        return value ? [{ type: 'log', text: value }] : [];
    }
    if (type === 'tool_call') {
        const name = stringField(o, ['name', 'tool']) || 'tool';
        const input = o.input !== undefined ? o.input : o.arguments !== undefined ? o.arguments : o.args;
        const summary = stringField(o, ['summary']) || toolSummary(name, input);
        return [{ type: 'tool_call', name, summary: summary.slice(0, 300), ...(input !== undefined ? { input } : {}) }];
    }
    if (type === 'tool_result') {
        const name = stringField(o, ['name', 'tool']);
        const isError = o.isError === true || o.is_error === true || str(o.status) === 'error';
        const summary = stringField(o, ['summary', 'output', 'content', 'message']) || (isError ? 'failed' : 'ok');
        return [
            {
                type: 'tool_result',
                ...(name ? { name } : {}),
                summary: summary.slice(0, 300),
                isError,
            },
        ];
    }
    if (type === 'ask') {
        const question = stringField(o, ['question', 'text', 'message']);
        return question ? [{ type: 'ask', question }] : [];
    }
    if (type === 'usage') return [usageFrom(o)];
    if (type === 'error') {
        const message = stringField(o, ['message']) || str(obj(o.error).message) || 'HTTP runner reported an error';
        const kind = asErrorKind(str(o.kind)) ?? classify(message);
        return [{ type: 'error', kind, message: message.slice(0, 400) }];
    }
    if (type === 'result' || type === 'done' || type === 'complete') {
        const events: RunnerEvent[] = [];
        const message = stringField(o, ['result', 'text', 'content']);
        if (type === 'result' && message.trim()) events.push({ type: 'text', text: message });
        if (o.usage && typeof o.usage === 'object' && !Array.isArray(o.usage)) events.push(usageFrom(o));
        const failed = o.is_error === true || str(o.status) === 'error' || Boolean(o.error);
        if (failed) {
            const errorMessage =
                stringField(o, ['message']) || str(obj(o.error).message) || message || 'HTTP request failed';
            events.push({ type: 'error', kind: classify(errorMessage), message: errorMessage.slice(0, 400) });
        }
        return events;
    }
    const fallback = stringField(o, ['text', 'delta', 'content']);
    return fallback ? [{ type: 'text', text: fallback }] : [];
}

function configuredUrl(req: RunRequest): string {
    return (req.env.AKOSO_HTTP_URL ?? process.env.AKOSO_HTTP_URL ?? '').trim();
}

function validateUrl(raw: string): URL {
    if (!raw) {
        throw new Error('AKOSO_HTTP_URL is not set: set it to the URL that accepts POST and streams SSE');
    }
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        throw new Error(`AKOSO_HTTP_URL is not a valid URL: ${raw}`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new Error(`AKOSO_HTTP_URL must start with http:// or https://: ${raw}`);
    }
    return url;
}

function requestFailure(status: number, statusText: string, detail: string): { kind: ErrorKind; message: string } {
    const message = `HTTP ${status} ${statusText}${detail ? `: ${detail}` : ''}`.slice(0, 400);
    if (status === 401 || status === 403) return { kind: 'auth', message };
    if (status === 429) {
        const kind = /quota|credit|billing/i.test(detail) ? 'quota' : 'rate_limit';
        return { kind, message };
    }
    if (status === 408 || status === 504) return { kind: 'timeout', message };
    const fromText = classify(detail);
    return { kind: fromText === 'other' ? 'other' : fromText, message };
}

export default defineRunner({
    id: 'http',
    displayName: 'HTTP (SSE)',
    capabilities: { resume: false, usage: true, streaming: true },
    async checkEnv() {
        const raw = (process.env.AKOSO_HTTP_URL ?? '').trim();
        if (!raw) {
            return {
                ok: false,
                problems: ['AKOSO_HTTP_URL is not set: set it to the URL that accepts POST and streams SSE'],
            };
        }
        try {
            const url = validateUrl(raw);
            return { ok: true, location: url.toString(), problems: [] };
        } catch (error) {
            return {
                ok: false,
                location: raw,
                problems: [error instanceof Error ? error.message : String(error)],
            };
        }
    },
    start(req) {
        const channel = newEventChannel<RunnerEvent>();
        const controller = new AbortController();
        let stopped = false;
        let timedOut = false;
        let usage = emptyUsage();
        let finalText = '';
        let sessionId: string | undefined;
        let reported: { kind: ErrorKind; message: string } | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;

        const onAbort = () => {
            stopped = true;
            controller.abort();
        };
        if (req.signal) {
            if (req.signal.aborted) {
                stopped = true;
                controller.abort();
            } else {
                req.signal.addEventListener('abort', onAbort, { once: true });
            }
        }
        if (req.timeoutMs > 0) {
            timer = setTimeout(() => {
                timedOut = true;
                controller.abort();
            }, req.timeoutMs);
        }

        const emit = (event: RunnerEvent): void => {
            switch (event.type) {
                case 'usage':
                    usage = addUsage(usage, event.usage);
                    break;
                case 'text':
                    finalText = event.text;
                    break;
                case 'session':
                    sessionId = event.sessionId;
                    break;
                case 'error':
                    reported = { kind: event.kind, message: event.message };
                    break;
                default:
                    break;
            }
            channel.push(event);
        };

        const failure = (kind: 'stopped' | 'timeout'): RunResult => {
            const message =
                kind === 'timeout' ? `stopped after ${Math.max(1, Math.round(req.timeoutMs / 60_000))} min` : 'stopped';
            const error = { kind, message };
            emit({ type: 'error', ...error });
            return { ok: false, exitCode: -9, finalText, sessionId, usage, error };
        };

        const result = (async (): Promise<RunResult> => {
            const url = validateUrl(configuredUrl(req));
            const token = (req.env.AKOSO_HTTP_TOKEN ?? process.env.AKOSO_HTTP_TOKEN ?? '').trim();
            const headers: Record<string, string> = {
                'content-type': 'application/json',
                accept: 'text/event-stream',
            };
            if (token) headers.authorization = `Bearer ${token}`;
            const body = {
                prompt: req.prompt,
                model: req.model ?? '',
                role: req.role,
                project: req.project,
                task: req.task,
                runId: req.runId,
                cwd: req.cwd,
                artifactDir: req.artifactDir,
                extraDirs: req.extraDirs,
                resumeSession: req.resumeSession ?? null,
            };
            const response = await fetch(url, {
                method: 'POST',
                headers,
                body: JSON.stringify(body),
                signal: controller.signal,
            });
            if (!response.ok) {
                let detail = '';
                try {
                    detail = (await response.text()).trim().slice(0, 300);
                } catch {
                    detail = '';
                }
                const error = requestFailure(response.status, response.statusText, detail);
                emit({ type: 'error', ...error });
                return { ok: false, exitCode: 1, finalText, sessionId, usage, error };
            }
            const state: Record<string, unknown> = {};
            const parser = newSseParser((event) => {
                for (const mapped of mapHttpPayload(event.data, event.event, state)) emit(mapped);
            });
            if (response.body) {
                const reader = response.body.getReader();
                const decoder = new TextDecoder('utf-8', { fatal: false });
                try {
                    for (;;) {
                        const { done, value } = await reader.read();
                        if (done) break;
                        parser.push(decoder.decode(value, { stream: true }));
                    }
                    parser.push(decoder.decode());
                    parser.flush();
                } finally {
                    try {
                        reader.releaseLock();
                    } catch {
                        // the stream was already released by an abort
                    }
                }
            }
            if (stopped) return failure('stopped');
            if (timedOut) return failure('timeout');
            if (reported) return { ok: false, exitCode: 1, finalText, sessionId, usage, error: reported };
            return { ok: true, exitCode: 0, finalText, sessionId, usage };
        })()
            .catch((error: unknown): RunResult => {
                if (stopped) return failure('stopped');
                if (timedOut) return failure('timeout');
                const message = error instanceof Error ? error.message : String(error);
                const failureInfo = { kind: classify(message), message: message.slice(0, 400) };
                emit({ type: 'error', ...failureInfo });
                return { ok: false, exitCode: 1, finalText, sessionId, usage, error: failureInfo };
            })
            .finally(() => {
                if (timer) clearTimeout(timer);
                req.signal?.removeEventListener('abort', onAbort);
                channel.end();
            });

        return {
            events: channel,
            result,
            stop: () => {
                stopped = true;
                controller.abort();
            },
        };
    },
});
