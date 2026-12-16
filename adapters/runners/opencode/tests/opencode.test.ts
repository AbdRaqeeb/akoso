import { describe, expect, test } from 'bun:test';
import opencode, { parseModels, parseOpencodeLine } from '../src';

const line = (o: unknown) => JSON.stringify(o);

describe('opencode json events', () => {
    test('text, tools, usage, session once', () => {
        const state = {};
        expect(
            parseOpencodeLine(line({ type: 'step_start', sessionID: 'ses_1', part: { type: 'step-start' } }), state)
        ).toEqual([{ type: 'session', sessionId: 'ses_1' }]);
        expect(
            parseOpencodeLine(line({ type: 'text', sessionID: 'ses_1', part: { type: 'text', text: 'Done.' } }), state)
        ).toEqual([{ type: 'text', text: 'Done.' }]);
        expect(
            parseOpencodeLine(
                line({
                    type: 'tool_use',
                    sessionID: 'ses_1',
                    part: {
                        type: 'tool',
                        tool: 'edit',
                        state: { status: 'completed', input: { filePath: 'src/a.ts' } },
                    },
                }),
                state
            )
        ).toEqual([{ type: 'tool_call', name: 'edit', summary: 'Edit src/a.ts', input: { filePath: 'src/a.ts' } }]);
        expect(
            parseOpencodeLine(
                line({
                    type: 'tool_use',
                    part: {
                        type: 'tool',
                        tool: 'bash',
                        state: { status: 'error', input: { command: 'x' }, error: 'boom' },
                    },
                }),
                state
            )
        ).toEqual([
            { type: 'tool_call', name: 'bash', summary: 'Bash x', input: { command: 'x' } },
            { type: 'tool_result', name: 'bash', summary: 'boom', isError: true },
        ]);
        expect(
            parseOpencodeLine(
                line({
                    type: 'step_finish',
                    part: {
                        type: 'step-finish',
                        cost: 0.02,
                        tokens: { input: 100, output: 50, reasoning: 5, cache: { read: 1000, write: 10 } },
                    },
                }),
                state
            )
        ).toEqual([{ type: 'usage', usage: { inputTokens: 100, outputTokens: 55, cacheTokens: 1010, costUsd: 0.02 } }]);
    });

    test('errors and models', () => {
        expect(
            parseOpencodeLine(
                line({ type: 'error', error: { name: 'APIError', data: { message: 'Rate limit exceeded' } } })
            )[0]
        ).toMatchObject({ type: 'error', kind: 'rate_limit' });
        expect(
            parseModels('anthropic/claude-sonnet-5-5\nopenai/gpt-x\n\nnot a model\nanthropic/claude-sonnet-5-5\n')
        ).toEqual([
            { id: '', label: 'default (CLI)' },
            { id: 'anthropic/claude-sonnet-5-5', label: 'anthropic/claude-sonnet-5-5' },
            { id: 'openai/gpt-x', label: 'openai/gpt-x' },
        ]);
        const cmd = opencode.command({
            role: 'verifier',
            prompt: 'Check',
            cwd: '/w',
            artifactDir: '/r',
            extraDirs: [],
            model: 'anthropic/claude-sonnet-5-5',
            timeoutMs: 1,
            env: {},
            project: 'p',
            task: 't',
            runId: 1,
        });
        expect(cmd.args).toEqual([
            'run',
            'Check',
            '--format',
            'json',
            '--auto',
            '--model',
            'anthropic/claude-sonnet-5-5',
        ]);
    });
});

test('declares where its CLI reads skills', () => {
    expect(opencode.skillsDir).toBe('.opencode/skills');
});
