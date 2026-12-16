import { describe, expect, test } from 'bun:test';
import gemini, { parseGeminiLine } from '../src';

const line = (o: unknown) => JSON.stringify(o);

describe('gemini stream-json', () => {
    test('init, messages, tool calls, results and usage', () => {
        const state: Record<string, unknown> = {};
        expect(
            parseGeminiLine(line({ type: 'init', timestamp: 't', session_id: 'sess-1', model: 'gemini-3-pro' }), state)
        ).toEqual([{ type: 'session', sessionId: 'sess-1' }]);
        expect(parseGeminiLine(line({ type: 'init', session_id: 'sess-1', model: 'gemini-3-pro' }), state)).toEqual([]);
        expect(parseGeminiLine(line({ type: 'message', role: 'user', content: 'Do it' }), state)).toEqual([]);
        expect(
            parseGeminiLine(line({ type: 'message', role: 'assistant', content: 'Hel', delta: true }), state)
        ).toEqual([{ type: 'text', text: 'Hel' }]);
        expect(
            parseGeminiLine(line({ type: 'message', role: 'assistant', content: 'lo', delta: true }), state)
        ).toEqual([{ type: 'text', text: 'lo' }]);
        expect(
            parseGeminiLine(
                line({
                    type: 'tool_use',
                    tool_name: 'Read',
                    tool_id: 'read-1',
                    parameters: { file_path: '/w/a.ts' },
                }),
                state
            )
        ).toEqual([{ type: 'tool_call', name: 'Read', summary: 'Read /w/a.ts', input: { file_path: '/w/a.ts' } }]);
        expect(
            parseGeminiLine(
                line({ type: 'tool_result', tool_id: 'read-1', status: 'success', output: 'file body' }),
                state
            )
        ).toEqual([{ type: 'tool_result', name: 'Read', summary: 'file body', isError: false }]);
        expect(
            parseGeminiLine(
                line({
                    type: 'tool_result',
                    tool_id: 'missing',
                    status: 'error',
                    error: { type: 'NOT_FOUND', message: 'no such file' },
                }),
                state
            )
        ).toEqual([{ type: 'tool_result', summary: 'no such file', isError: true }]);
        expect(
            parseGeminiLine(
                line({
                    type: 'result',
                    status: 'success',
                    stats: {
                        total_tokens: 80,
                        input_tokens: 50,
                        output_tokens: 30,
                        cached: 10,
                        input: 40,
                        duration_ms: 1200,
                        tool_calls: 1,
                        models: { 'gemini-3-pro': { total_tokens: 80 } },
                    },
                }),
                state
            )
        ).toEqual([
            {
                type: 'usage',
                usage: {
                    inputTokens: 50,
                    outputTokens: 30,
                    cacheTokens: 10,
                    costUsd: 0,
                    model: 'gemini-3-pro',
                },
            },
            { type: 'text', text: 'Hello' },
        ]);
    });

    test('warnings are logs; errors and result errors are classified', () => {
        expect(parseGeminiLine(line({ type: 'error', severity: 'warning', message: 'Loop detected' }))).toEqual([
            { type: 'log', text: 'Loop detected' },
        ]);
        expect(
            parseGeminiLine(line({ type: 'error', severity: 'error', message: 'API key not valid' }))[0]
        ).toMatchObject({ type: 'error', kind: 'auth' });
        expect(
            parseGeminiLine(
                line({
                    type: 'result',
                    status: 'error',
                    error: { type: 'MaxSessionTurnsError', message: 'Maximum session turns exceeded' },
                    stats: { input_tokens: 10, output_tokens: 5, cached: 0 },
                })
            )
        ).toEqual([
            {
                type: 'usage',
                usage: { inputTokens: 10, outputTokens: 5, cacheTokens: 0, costUsd: 0 },
            },
            {
                type: 'error',
                kind: 'other',
                message: 'Maximum session turns exceeded',
            },
        ]);
        expect(parseGeminiLine(line({ type: 'error', severity: 'error', message: 'Resource exhausted: 429' }))).toEqual(
            expect.arrayContaining([expect.objectContaining({ type: 'error', kind: 'rate_limit' })])
        );
        expect(parseGeminiLine('not json')).toEqual([]);
        expect(parseGeminiLine(line({ type: 'unknown' }))).toEqual([]);
    });

    test('command line, model, include directories and resume', () => {
        const cmd = gemini.command({
            role: 'verifier',
            prompt: 'Check',
            cwd: '/w',
            artifactDir: '/r',
            extraDirs: ['/repo'],
            model: 'gemini-3-pro',
            timeoutMs: 1,
            env: {},
            project: 'p',
            task: 't',
            runId: 1,
            resumeSession: 'sess-1',
        });
        expect(cmd).toEqual({
            bin: 'gemini',
            args: [
                '--output-format',
                'stream-json',
                '--prompt',
                'Check',
                '--approval-mode',
                'yolo',
                '--skip-trust',
                '--include-directories',
                '/r',
                '--include-directories',
                '/repo',
                '--model',
                'gemini-3-pro',
                '--resume',
                'sess-1',
            ],
        });
        expect(gemini.capabilities).toEqual({ resume: true, usage: true, streaming: true });
    });
});

test('declares where its CLI reads skills', () => {
    expect(gemini.skillsDir).toBe('.gemini/skills');
});
