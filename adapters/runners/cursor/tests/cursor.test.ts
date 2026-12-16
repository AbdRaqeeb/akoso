import { describe, expect, test } from 'bun:test';
import cursor, { parseCursorLine } from '../src';

const line = (o: unknown) => JSON.stringify(o);

describe('cursor-agent stream-json', () => {
    test('init, assistant text/thinking, tool calls and results, usage and final text', () => {
        const state: Record<string, unknown> = {};
        expect(
            parseCursorLine(
                line({
                    type: 'system',
                    subtype: 'init',
                    session_id: 'chat-1',
                    model: 'sonnet-4.5',
                    cwd: '/w',
                }),
                state
            )
        ).toEqual([{ type: 'session', sessionId: 'chat-1' }]);
        expect(
            parseCursorLine(
                line({
                    type: 'assistant',
                    session_id: 'chat-1',
                    message: {
                        role: 'assistant',
                        model: 'sonnet-4.5',
                        content: [{ type: 'text', text: 'Working.' }],
                    },
                }),
                state
            )
        ).toEqual([{ type: 'text', text: 'Working.' }]);
        expect(
            parseCursorLine(
                line({
                    type: 'thinking',
                    session_id: 'chat-1',
                    text: 'Check the tests.',
                }),
                state
            )
        ).toEqual([{ type: 'thinking', text: 'Check the tests.' }]);
        expect(
            parseCursorLine(
                line({
                    type: 'tool_call',
                    subtype: 'started',
                    call_id: 'call-1',
                    session_id: 'chat-1',
                    tool_call: { readToolCall: { args: { path: '/w/a.ts' } } },
                }),
                state
            )
        ).toEqual([{ type: 'tool_call', name: 'Read', summary: 'Read /w/a.ts', input: { path: '/w/a.ts' } }]);
        expect(
            parseCursorLine(
                line({
                    type: 'tool_call',
                    subtype: 'completed',
                    call_id: 'call-1',
                    session_id: 'chat-1',
                    tool_call: {
                        readToolCall: {
                            args: { path: '/w/a.ts' },
                            result: { success: { content: 'file body' } },
                        },
                    },
                }),
                state
            )
        ).toEqual([{ type: 'tool_result', name: 'Read', summary: 'file body', isError: false }]);
        expect(
            parseCursorLine(
                line({
                    type: 'tool_call',
                    subtype: 'started',
                    call_id: 'call-2',
                    tool_call: { shellToolCall: { args: { command: 'bun test' } } },
                }),
                state
            )
        ).toEqual([{ type: 'tool_call', name: 'Bash', summary: 'Bash bun test', input: { command: 'bun test' } }]);
        expect(
            parseCursorLine(
                line({
                    type: 'tool_call',
                    subtype: 'completed',
                    call_id: 'call-2',
                    tool_call: {
                        shellToolCall: {
                            args: { command: 'bun test' },
                            result: { success: { output: 'ok' } },
                        },
                    },
                }),
                state
            )
        ).toEqual([{ type: 'tool_result', name: 'Bash', summary: 'ok', isError: false }]);
        expect(
            parseCursorLine(
                line({
                    type: 'tool_call',
                    subtype: 'completed',
                    call_id: 'call-3',
                    tool_call: {
                        editToolCall: {
                            args: { path: '/w/a.ts' },
                            result: { error: { message: 'patch conflict' } },
                        },
                    },
                }),
                state
            )
        ).toEqual([
            { type: 'tool_call', name: 'Edit', summary: 'Edit /w/a.ts', input: { path: '/w/a.ts' } },
            { type: 'tool_result', name: 'Edit', summary: 'patch conflict', isError: true },
        ]);
        expect(
            parseCursorLine(
                line({
                    type: 'result',
                    subtype: 'success',
                    is_error: false,
                    result: 'All done',
                    session_id: 'chat-1',
                    usage: {
                        inputTokens: 12,
                        outputTokens: 30,
                        cacheReadTokens: 100,
                        cacheWriteTokens: 5,
                    },
                }),
                state
            )
        ).toEqual([
            {
                type: 'usage',
                usage: {
                    inputTokens: 12,
                    outputTokens: 30,
                    cacheTokens: 105,
                    costUsd: 0,
                    model: 'sonnet-4.5',
                },
            },
            { type: 'text', text: 'All done' },
        ]);
    });

    test('user tool results, stream_event deltas, errors and malformed lines', () => {
        const state: Record<string, unknown> = {};
        expect(
            parseCursorLine(
                line({
                    type: 'user',
                    session_id: 'chat-2',
                    message: {
                        content: [{ type: 'tool_result', is_error: true, content: 'boom' }],
                    },
                }),
                state
            )
        ).toEqual([
            { type: 'session', sessionId: 'chat-2' },
            { type: 'tool_result', summary: 'boom', isError: true },
        ]);
        expect(
            parseCursorLine(
                line({
                    type: 'stream_event',
                    event: { delta: { type: 'text_delta', text: 'Hi' } },
                }),
                state
            )
        ).toEqual([{ type: 'text', text: 'Hi' }]);
        expect(
            parseCursorLine(
                line({
                    type: 'result',
                    subtype: 'error',
                    is_error: true,
                    error: { message: 'Invalid API key' },
                }),
                state
            )[0]
        ).toMatchObject({ type: 'error', kind: 'auth' });
        expect(parseCursorLine(line({ type: 'error', message: 'Rate limit exceeded (429)' }))[0]).toMatchObject({
            type: 'error',
            kind: 'rate_limit',
        });
        expect(parseCursorLine('not json')).toEqual([]);
        expect(parseCursorLine(line({ type: 'unknown' }))).toEqual([]);
    });

    test('command line, model and resume', () => {
        const cmd = cursor.command({
            role: 'builder',
            prompt: 'Fix it',
            cwd: '/w',
            artifactDir: '/r',
            extraDirs: [],
            model: 'sonnet-4.5',
            timeoutMs: 1,
            env: {},
            project: 'p',
            task: 't',
            runId: 1,
            resumeSession: 'chat-1',
        });
        expect(cmd).toEqual({
            bin: 'cursor-agent',
            args: [
                '-p',
                'Fix it',
                '--output-format',
                'stream-json',
                '--yolo',
                '--trust',
                '--model',
                'sonnet-4.5',
                '--resume',
                'chat-1',
            ],
        });
        expect(cursor.capabilities).toEqual({ resume: true, usage: true, streaming: true });
    });
});

test('declares where its CLI reads skills', () => {
    expect(cursor.skillsDir).toBe('.cursor/skills');
});
