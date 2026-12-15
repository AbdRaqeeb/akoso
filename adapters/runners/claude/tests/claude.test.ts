import { describe, expect, test } from 'bun:test';
import claude, { parseClaudeLine } from '../src';

const line = (o: unknown) => JSON.stringify(o);

describe('claude stream-json', () => {
    test('session, text, tools, tool errors, result with usage', () => {
        expect(
            parseClaudeLine(line({ type: 'system', subtype: 'init', session_id: 'abc-123', model: 'claude-haiku-5-5' }))
        ).toEqual([{ type: 'session', sessionId: 'abc-123' }]);
        expect(
            parseClaudeLine(
                line({
                    type: 'assistant',
                    message: {
                        model: 'claude-haiku-5-5',
                        content: [
                            { type: 'thinking', thinking: 'plan' },
                            { type: 'text', text: 'Reading the note.' },
                            { type: 'tool_use', name: 'Read', input: { file_path: '/w/note.txt' } },
                            { type: 'tool_use', name: 'Bash', input: { command: 'bun test' } },
                        ],
                    },
                })
            )
        ).toEqual([
            { type: 'thinking', text: 'plan' },
            { type: 'text', text: 'Reading the note.' },
            { type: 'tool_call', name: 'Read', summary: 'Read /w/note.txt', input: { file_path: '/w/note.txt' } },
            { type: 'tool_call', name: 'Bash', summary: 'Bash bun test', input: { command: 'bun test' } },
        ]);
        expect(
            parseClaudeLine(
                line({
                    type: 'user',
                    message: { content: [{ type: 'tool_result', is_error: true, content: 'no such file' }] },
                })
            )
        ).toEqual([{ type: 'tool_result', summary: 'no such file', isError: true }]);
        expect(
            parseClaudeLine(
                line({
                    type: 'result',
                    subtype: 'success',
                    is_error: false,
                    result: 'hi',
                    total_cost_usd: 0.0123,
                    duration_ms: 4200,
                    usage: {
                        input_tokens: 10,
                        output_tokens: 20,
                        cache_read_input_tokens: 300,
                        cache_creation_input_tokens: 5,
                    },
                })
            )
        ).toEqual([
            { type: 'usage', usage: { inputTokens: 10, outputTokens: 20, cacheTokens: 305, costUsd: 0.0123 } },
            { type: 'text', text: 'hi' },
        ]);
    });

    test('limits and errors are classified', () => {
        const synthetic = parseClaudeLine(
            line({
                type: 'assistant',
                message: {
                    model: '<synthetic>',
                    content: [{ type: 'text', text: 'Claude usage limit reached. Resets 5pm.' }],
                },
            })
        );
        expect(synthetic[0]).toMatchObject({ type: 'error', kind: 'quota' });
        expect(
            parseClaudeLine(
                line({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', utilization: 1 } })
            )[0]
        ).toMatchObject({ type: 'error', kind: 'quota' });
        expect(
            parseClaudeLine(
                line({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', utilization: 0.4 } })
            )
        ).toEqual([]);
        expect(
            parseClaudeLine(line({ type: 'result', is_error: true, result: 'Invalid API key · Please run /login' })).at(
                -1
            )
        ).toMatchObject({
            type: 'error',
            kind: 'auth',
        });
        expect(parseClaudeLine('not json')).toEqual([]);
        expect(parseClaudeLine(line({ type: 'stream_event' }))).toEqual([]);
    });

    test('command line', () => {
        const cmd = claude.command({
            role: 'builder',
            prompt: 'Do it',
            cwd: '/w',
            artifactDir: '/runs/1',
            extraDirs: ['/repo'],
            model: 'sonnet',
            timeoutMs: 1000,
            env: {},
            resumeSession: 'abc',
            project: 'p',
            task: 'T-1',
            runId: 1,
        });
        expect(cmd.bin).toBe('claude');
        expect(cmd.args).toEqual([
            '-p',
            'Do it',
            '--output-format',
            'stream-json',
            '--verbose',
            '--dangerously-skip-permissions',
            '--add-dir',
            '/runs/1',
            '--add-dir',
            '/repo',
            '--model',
            'sonnet',
            '--resume',
            'abc',
        ]);
    });
});
