import { describe, expect, test } from 'bun:test';
import type { RunnerEvent, RunRequest } from '@akoso/adapter-sdk';
import httpRunner, { mapHttpPayload, newSseParser, parseSseText } from '../src';

const req = (over: Partial<RunRequest> = {}): RunRequest => ({
    role: 'builder',
    prompt: 'Do it',
    cwd: '/w',
    artifactDir: '/r',
    extraDirs: ['/repo'],
    model: 'm1',
    timeoutMs: 5000,
    env: {},
    resumeSession: 'sess-old',
    project: 'p',
    task: 'T-1',
    runId: 7,
    ...over,
});

async function collect(handle: ReturnType<typeof httpRunner.start>) {
    const events: RunnerEvent[] = [];
    for await (const event of handle.events) events.push(event);
    return { events, result: await handle.result };
}

describe('SSE parser and payload mapping', () => {
    test('parses comments, event names, multi-line data and trailing events across chunks', () => {
        const events: { event?: string; data: string }[] = [];
        const parser = newSseParser((event) => events.push(event));
        parser.push(': keepalive\r\nevent: greet\r\ndata: hel');
        parser.push('lo\r\ndata: world\r\n\r\ndata: [DONE]\n\n');
        parser.flush();
        expect(events).toEqual([{ event: 'greet', data: 'hello\nworld' }, { data: '[DONE]' }]);
        expect(parseSseText('data: last')).toEqual([{ data: 'last' }]);
        expect(parseSseText('event: text\ndata: hello\n\n')).toEqual([{ event: 'text', data: 'hello' }]);
    });

    test('maps RunnerEvent JSON and plain text payloads', () => {
        const state: Record<string, unknown> = {};
        expect(mapHttpPayload('{"type":"session","sessionId":"s1"}', undefined, state)).toEqual([
            { type: 'session', sessionId: 's1' },
        ]);
        expect(mapHttpPayload('{"type":"text","text":"Hi"}')).toEqual([{ type: 'text', text: 'Hi' }]);
        expect(mapHttpPayload('plain words')).toEqual([{ type: 'text', text: 'plain words' }]);
        expect(mapHttpPayload('[DONE]')).toEqual([]);
        expect(mapHttpPayload('{"type":"thinking","text":"hmm"}')).toEqual([{ type: 'thinking', text: 'hmm' }]);
        expect(mapHttpPayload('{"type":"tool_call","name":"Bash","input":{"command":"bun test"}}')).toEqual([
            {
                type: 'tool_call',
                name: 'Bash',
                summary: 'Bash bun test',
                input: { command: 'bun test' },
            },
        ]);
        expect(mapHttpPayload('{"type":"tool_result","name":"Read","output":"missing","is_error":true}')).toEqual([
            { type: 'tool_result', name: 'Read', summary: 'missing', isError: true },
        ]);
        expect(
            mapHttpPayload(
                '{"type":"usage","usage":{"input_tokens":5,"output_tokens":6,"cached_tokens":2,"cost_usd":0.01,"model":"m"}}'
            )
        ).toEqual([
            {
                type: 'usage',
                usage: { inputTokens: 5, outputTokens: 6, cacheTokens: 2, costUsd: 0.01, model: 'm' },
            },
        ]);
        expect(mapHttpPayload('{"type":"error","kind":"quota","message":"no credits"}')).toEqual([
            { type: 'error', kind: 'quota', message: 'no credits' },
        ]);
        expect(mapHttpPayload('{"type":"error","message":"401 unauthorized"}')[0]).toMatchObject({
            type: 'error',
            kind: 'auth',
        });
        expect(mapHttpPayload('{"type":"result","result":"Done","usage":{"input_tokens":1}}')).toEqual([
            { type: 'text', text: 'Done' },
            {
                type: 'usage',
                usage: { inputTokens: 1, outputTokens: 0, cacheTokens: 0, costUsd: 0 },
            },
        ]);
    });
});

describe('http runner', () => {
    test('POSTs the prompt and streams SSE events into the result', async () => {
        let seen: { method: string; auth: string | null; contentType: string | null; body: unknown } | undefined;
        const server = Bun.serve({
            hostname: '127.0.0.1',
            port: 0,
            async fetch(request) {
                seen = {
                    method: request.method,
                    auth: request.headers.get('authorization'),
                    contentType: request.headers.get('content-type'),
                    body: await request.json(),
                };
                const stream = [
                    'data: {"type":"session","sessionId":"http-1"}\n\n',
                    'data: {"type":"text","text":"Working."}\n\n',
                    'data: {"type":"usage","inputTokens":3,"outputTokens":4,"costUsd":0.02}\n\n',
                    'data: {"type":"result","result":"Done"}\n\n',
                ].join('');
                return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
            },
        });
        try {
            const handle = httpRunner.start(
                req({
                    env: {
                        AKOSO_HTTP_URL: `http://127.0.0.1:${server.port}/run`,
                        AKOSO_HTTP_TOKEN: 'secret',
                    },
                })
            );
            const { events, result } = await collect(handle);
            expect(seen).toEqual({
                method: 'POST',
                auth: 'Bearer secret',
                contentType: 'application/json',
                body: {
                    prompt: 'Do it',
                    model: 'm1',
                    role: 'builder',
                    project: 'p',
                    task: 'T-1',
                    runId: 7,
                    cwd: '/w',
                    artifactDir: '/r',
                    extraDirs: ['/repo'],
                    resumeSession: 'sess-old',
                },
            });
            expect(events).toEqual([
                { type: 'session', sessionId: 'http-1' },
                { type: 'text', text: 'Working.' },
                {
                    type: 'usage',
                    usage: { inputTokens: 3, outputTokens: 4, cacheTokens: 0, costUsd: 0.02 },
                },
                { type: 'text', text: 'Done' },
            ]);
            expect(result).toMatchObject({
                ok: true,
                exitCode: 0,
                finalText: 'Done',
                sessionId: 'http-1',
                usage: { inputTokens: 3, outputTokens: 4, costUsd: 0.02 },
            });
        } finally {
            server.stop(true);
        }
    });

    test('failed status codes are classified and emitted', async () => {
        const server = Bun.serve({
            hostname: '127.0.0.1',
            port: 0,
            fetch: () => new Response('Invalid API key', { status: 401 }),
        });
        try {
            const handle = httpRunner.start(req({ env: { AKOSO_HTTP_URL: `http://127.0.0.1:${server.port}/run` } }));
            const { events, result } = await collect(handle);
            expect(result.ok).toBe(false);
            expect(result.exitCode).toBe(1);
            expect(result.error?.kind).toBe('auth');
            expect(result.error?.message).toContain('HTTP 401');
            expect(events).toContainEqual(expect.objectContaining({ type: 'error', kind: 'auth' }));
        } finally {
            server.stop(true);
        }
    });

    test('an error event ends with failure; missing URL is reported clearly', async () => {
        const server = Bun.serve({
            hostname: '127.0.0.1',
            port: 0,
            fetch: () =>
                new Response('data: {"type":"error","kind":"rate_limit","message":"slow down"}\n\n', {
                    headers: { 'content-type': 'text/event-stream' },
                }),
        });
        try {
            const { result } = await collect(
                httpRunner.start(req({ env: { AKOSO_HTTP_URL: `http://127.0.0.1:${server.port}/run` } }))
            );
            expect(result).toMatchObject({
                ok: false,
                exitCode: 1,
                error: { kind: 'rate_limit', message: 'slow down' },
            });
        } finally {
            server.stop(true);
        }
        const saved = process.env.AKOSO_HTTP_URL;
        delete process.env.AKOSO_HTTP_URL;
        try {
            const { events, result } = await collect(httpRunner.start(req({ env: {} })));
            expect(result.ok).toBe(false);
            expect(result.error?.message).toContain('AKOSO_HTTP_URL is not set');
            expect(events).toContainEqual(expect.objectContaining({ type: 'error' }));
        } finally {
            if (saved === undefined) delete process.env.AKOSO_HTTP_URL;
            else process.env.AKOSO_HTTP_URL = saved;
        }
    });

    test('stop and timeout abort the stream cleanly', async () => {
        const encoder = new TextEncoder();
        const server = Bun.serve({
            hostname: '127.0.0.1',
            port: 0,
            fetch: () =>
                new Response(
                    new ReadableStream({
                        start(controller) {
                            controller.enqueue(encoder.encode('data: {"type":"session","sessionId":"s-stop"}\n\n'));
                        },
                    }),
                    { headers: { 'content-type': 'text/event-stream' } }
                ),
        });
        try {
            const handle = httpRunner.start(req({ env: { AKOSO_HTTP_URL: `http://127.0.0.1:${server.port}/run` } }));
            const iterator = handle.events[Symbol.asyncIterator]();
            const first = await iterator.next();
            expect(first.value).toEqual({ type: 'session', sessionId: 's-stop' });
            handle.stop();
            const stopped = await handle.result;
            expect(stopped).toMatchObject({ ok: false, exitCode: -9, error: { kind: 'stopped' } });

            const timedOut = await collect(
                httpRunner.start(
                    req({
                        timeoutMs: 50,
                        env: { AKOSO_HTTP_URL: `http://127.0.0.1:${server.port}/run` },
                    })
                )
            );
            expect(timedOut.result).toMatchObject({
                ok: false,
                exitCode: -9,
                error: { kind: 'timeout' },
            });
        } finally {
            server.stop(true);
        }
    });
});

test('does not declare a skills directory', () => {
    expect(httpRunner.skillsDir).toBeUndefined();
});
