/**
 * Runs an agent through its adapter and turns what it does into events and a
 * result. CLI adapters only say how to build the command and read a line;
 * this host does the rest, the same way for every agent CLI:
 *
 * - a login shell (so nvm/fnm/asdf paths are there) with the project's env
 *   script sourced first
 * - every raw output line appended to `<artifactDir>/<role>.log`
 * - a timeout and a stop signal that kill the whole process tree
 * - usage totalled across events, the last text kept as the final answer
 * - a failed exit classified (quota, rate limit, auth, …) from the output
 */

import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
    addUsage,
    type CliRunner,
    type ErrorKind,
    emptyUsage,
    newEventChannel,
    type RunnerAdapter,
    type RunnerEvent,
    type RunnerHandle,
    type RunRequest,
    type RunResult,
    type Usage,
} from '@akoso/adapter-sdk';
import { bashCommand, isAppError, stream } from '@akoso/shared';

export interface HostOptions {
    /** The project's env script (relative to cwd), sourced before the agent starts. */
    envScript?: string;
    /** Use a login shell. Default true. */
    login?: boolean;
    /** Replace secret values in role logs, events and results (e.g. with ***). */
    mask?: (text: string) => string;
    /** Deep-mask structured event data such as tool-call inputs. */
    maskValue?: (value: unknown) => unknown;
}

/** Plain-language failure classes from common agent CLI messages. */
const FAILURE_PATTERNS: [RegExp, ErrorKind, string][] = [
    [/usage limit|quota|credit balance|insufficient[_ ]credits?|billing/i, 'quota', 'quota or usage limit reached'],
    [/rate[_ ]limit|too many requests|\b429\b|overloaded/i, 'rate_limit', 'rate limited; try again shortly'],
    [
        /invalid api key|unauthori[sz]ed|\b401\b|not logged in|please run .*login|authentication/i,
        'auth',
        'not signed in',
    ],
    [
        /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|network error|getaddrinfo|socket hang up/i,
        'network',
        'network error',
    ],
];

/** Best-effort classification of a failure from the end of the output. */
export function classifyOutput(tail: string): { kind: ErrorKind; message: string } | undefined {
    const lines = tail.split('\n').filter((l) => l.trim());
    for (let i = lines.length - 1; i >= 0 && i >= lines.length - 60; i--) {
        const line = lines[i] as string;
        for (const [pattern, kind, fallback] of FAILURE_PATTERNS) {
            if (pattern.test(line)) {
                const text = line.length < 300 && !line.startsWith('{') ? line.trim() : fallback;
                return { kind, message: text };
            }
        }
    }
    return undefined;
}

const MAX_TAIL = 64 * 1024;

/** Start a run with any runner adapter. */
export function startRun(adapter: RunnerAdapter, req: RunRequest, opts: HostOptions = {}): RunnerHandle {
    if (adapter.mode === 'custom') return adapter.start(req);
    return startCli(adapter, req, opts);
}

function startCli(adapter: CliRunner, req: RunRequest, opts: HostOptions): RunnerHandle {
    const channel = newEventChannel<RunnerEvent>();
    const maskText = (text: string): string => (opts.mask ? opts.mask(text) : text);
    const maskValue = (value: unknown): unknown => (opts.maskValue ? opts.maskValue(value) : value);
    const maskEvent = (event: RunnerEvent): RunnerEvent => {
        if (!opts.mask && !opts.maskValue) return event;
        switch (event.type) {
            case 'text':
            case 'thinking':
            case 'log':
                return { ...event, text: maskText(event.text) };
            case 'tool_call':
                return {
                    ...event,
                    summary: maskText(event.summary),
                    ...(event.input !== undefined ? { input: maskValue(event.input) } : {}),
                };
            case 'tool_result':
                return { ...event, summary: maskText(event.summary) };
            case 'ask':
                return { ...event, question: maskText(event.question) };
            case 'error':
                return { ...event, message: maskText(event.message) };
            default:
                return event;
        }
    };
    mkdirSync(req.artifactDir, { recursive: true });
    const logPath = join(req.artifactDir, `${req.role}.log`);
    const state: Record<string, unknown> = {};
    let usage: Usage = emptyUsage();
    let finalText = '';
    let sessionId: string | undefined;
    let reported: { kind: ErrorKind; message: string } | undefined;
    let tail = '';

    const emit = (rawEvent: RunnerEvent) => {
        const event = maskEvent(rawEvent);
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
        }
        channel.push(event);
    };

    const onLine = (line: string) => {
        const clean = maskText(line);
        try {
            appendFileSync(logPath, `${clean}\n`);
        } catch {
            /* the log is best effort; never stop the agent for it */
        }
        tail = `${tail}${clean}\n`.slice(-MAX_TAIL);
        let events: RunnerEvent[];
        try {
            events = adapter.parseLine(line, state);
        } catch {
            events = [];
        }
        if (events.length === 0 && line.trim() && !line.trimStart().startsWith('{')) {
            events = [{ type: 'log', text: line }];
        }
        for (const event of events) emit(event);
    };

    const failed = (kind: ErrorKind, message: string, exitCode = 127): RunResult => {
        const clean = maskText(message);
        channel.push({ type: 'error', kind, message: clean });
        channel.end();
        return { ok: false, exitCode, finalText: '', usage, error: { kind, message: clean } };
    };

    let cmd: string[];
    let extraEnv: Record<string, string> = {};
    try {
        const built = adapter.command(req);
        extraEnv = built.env ?? {};
        cmd = bashCommand([built.bin, ...built.args], { envScript: opts.envScript, cwd: req.cwd, login: opts.login });
    } catch (error) {
        const message = isAppError(error, 'shell/missing-bash')
            ? error.message
            : `could not start ${adapter.id}: ${String(error)}`;
        return { events: channel, result: Promise.resolve(failed('other', message)), stop() {} };
    }

    const handle = stream(cmd, {
        cwd: req.cwd,
        env: { NO_COLOR: '1', FORCE_COLOR: '0', ...req.env, ...extraEnv },
        timeoutMs: req.timeoutMs,
        onLine,
    });
    const onAbort = () => handle.stop();
    req.signal?.addEventListener('abort', onAbort, { once: true });
    if (req.signal?.aborted) handle.stop();

    const result = handle.exited.then(({ code, timedOut, stopped }): RunResult => {
        req.signal?.removeEventListener('abort', onAbort);
        let error: RunResult['error'];
        if (timedOut) {
            error = { kind: 'timeout', message: `stopped after ${Math.round(req.timeoutMs / 60_000)} min` };
        } else if (stopped || req.signal?.aborted) {
            error = { kind: 'stopped', message: 'stopped' };
        } else if (code === 127 && !reported && (!tail.trim() || /not found|could not be started/i.test(tail))) {
            error = {
                kind: 'missing_cli',
                message: `${adapter.id} could not be started (is it installed and on PATH?)`,
            };
        } else if (code !== 0 || reported) {
            error = reported ??
                adapter.classifyFailure?.(tail) ??
                classifyOutput(tail) ?? {
                    kind: 'other',
                    message: `${adapter.id} exited with code ${code}`,
                };
        }
        if (error) error = { ...error, message: maskText(error.message) };
        if (error && error !== reported) channel.push({ type: 'error', ...error });
        channel.end();
        return {
            ok: code === 0 && !error,
            exitCode: timedOut || stopped ? -9 : code,
            finalText,
            sessionId,
            usage,
            error,
        };
    });

    return { events: channel, result, stop: () => handle.stop() };
}
