import { describe, expect, test } from 'bun:test';
import codex, { parseCodexLine } from '../src';

const line = (o: unknown) => JSON.stringify(o);

describe('codex exec --json', () => {
    test('session, messages, reasoning, commands, file changes, MCP, web search, todos and usage', () => {
        const state: Record<string, unknown> = {};
        expect(parseCodexLine(line({ type: 'thread.started', thread_id: 'thread-1' }), state)).toEqual([
            { type: 'session', sessionId: 'thread-1' },
        ]);
        expect(parseCodexLine(line({ type: 'thread.started', thread_id: 'thread-1' }), state)).toEqual([]);
        expect(parseCodexLine(line({ type: 'turn.started' }), state)).toEqual([]);
        expect(
            parseCodexLine(
                line({
                    type: 'item.completed',
                    item: { id: 'i1', type: 'agent_message', text: 'Done.' },
                }),
                state
            )
        ).toEqual([{ type: 'text', text: 'Done.' }]);
        expect(
            parseCodexLine(
                line({
                    type: 'item.completed',
                    item: { id: 'i2', type: 'reasoning', text: 'Plan the change.' },
                }),
                state
            )
        ).toEqual([{ type: 'thinking', text: 'Plan the change.' }]);
        expect(
            parseCodexLine(
                line({
                    type: 'item.started',
                    item: {
                        id: 'i3',
                        type: 'command_execution',
                        command: 'bun test',
                        status: 'in_progress',
                    },
                }),
                state
            )
        ).toEqual([{ type: 'tool_call', name: 'Bash', summary: 'Bash bun test', input: { command: 'bun test' } }]);
        expect(
            parseCodexLine(
                line({
                    type: 'item.completed',
                    item: {
                        id: 'i3',
                        type: 'command_execution',
                        command: 'bun test',
                        aggregated_output: '2 tests failed',
                        exit_code: 1,
                        status: 'failed',
                    },
                }),
                state
            )
        ).toEqual([{ type: 'tool_result', name: 'Bash', summary: '2 tests failed', isError: true }]);
        expect(
            parseCodexLine(
                line({
                    type: 'item.completed',
                    item: {
                        id: 'i4',
                        type: 'file_change',
                        changes: [
                            { path: 'src/a.ts', kind: 'update' },
                            { path: 'src/b.ts', kind: 'add' },
                        ],
                        status: 'completed',
                    },
                }),
                state
            )
        ).toEqual([
            {
                type: 'tool_call',
                name: 'Edit',
                summary: 'Edit src/a.ts, src/b.ts',
                input: {
                    changes: [
                        { path: 'src/a.ts', kind: 'update' },
                        { path: 'src/b.ts', kind: 'add' },
                    ],
                },
            },
        ]);
        expect(
            parseCodexLine(
                line({
                    type: 'item.started',
                    item: {
                        id: 'i5',
                        type: 'mcp_tool_call',
                        server: 'akoso',
                        tool: 'issue_new',
                        arguments: { title: 'Follow up' },
                    },
                }),
                state
            )
        ).toEqual([
            {
                type: 'tool_call',
                name: 'akoso.issue_new',
                summary: 'akoso.issue_new',
                input: { title: 'Follow up' },
            },
        ]);
        expect(
            parseCodexLine(
                line({
                    type: 'item.completed',
                    item: {
                        id: 'i5',
                        type: 'mcp_tool_call',
                        server: 'akoso',
                        tool: 'issue_new',
                        status: 'completed',
                        result: { content: [{ type: 'text', text: 'Created T-2' }] },
                    },
                }),
                state
            )
        ).toEqual([{ type: 'tool_result', name: 'akoso.issue_new', summary: 'Created T-2', isError: false }]);
        expect(
            parseCodexLine(
                line({
                    type: 'item.started',
                    item: { id: 'i6', type: 'web_search', query: 'akoso docs' },
                }),
                state
            )
        ).toEqual([
            {
                type: 'tool_call',
                name: 'WebSearch',
                summary: 'WebSearch akoso docs',
                input: { query: 'akoso docs' },
            },
        ]);
        expect(
            parseCodexLine(
                line({
                    type: 'item.completed',
                    item: { id: 'i7', type: 'todo_list', items: [{ text: 'Ship', completed: true }] },
                }),
                state
            )
        ).toEqual([
            {
                type: 'tool_call',
                name: 'TodoWrite',
                summary: 'Plan updated',
                input: { items: [{ text: 'Ship', completed: true }] },
            },
        ]);
        expect(
            parseCodexLine(
                line({
                    type: 'turn.completed',
                    usage: {
                        input_tokens: 24763,
                        cached_input_tokens: 24448,
                        cache_write_input_tokens: 10,
                        output_tokens: 122,
                        reasoning_output_tokens: 8,
                    },
                }),
                state
            )
        ).toEqual([
            {
                type: 'usage',
                usage: { inputTokens: 24763, outputTokens: 130, cacheTokens: 24458, costUsd: 0 },
            },
        ]);
    });

    test('warnings stay logs; failures and auth/quota/rate-limit errors are classified', () => {
        expect(
            parseCodexLine(
                line({ type: 'item.completed', item: { type: 'error', message: 'warn', severity: 'warning' } })
            )
        ).toEqual([{ type: 'log', text: 'warn' }]);
        expect(
            parseCodexLine(
                line({
                    type: 'turn.failed',
                    error: { message: 'exceeded your current quota' },
                })
            )[0]
        ).toMatchObject({ type: 'error', kind: 'quota' });
        expect(
            parseCodexLine(
                line({
                    type: 'error',
                    message: 'Not logged in. Run `codex login` or set CODEX_API_KEY.',
                })
            )[0]
        ).toMatchObject({ type: 'error', kind: 'auth' });
        expect(parseCodexLine(line({ type: 'error', message: '429 Too Many Requests' }))[0]).toMatchObject({
            type: 'error',
            kind: 'rate_limit',
        });
        expect(
            parseCodexLine(
                line({
                    type: 'item.completed',
                    item: { type: 'error', message: 'billing quota exhausted' },
                })
            )[0]
        ).toMatchObject({ type: 'error', kind: 'quota' });
        expect(parseCodexLine('not json')).toEqual([]);
        expect(parseCodexLine(line({ type: 'item.updated', item: { type: 'unknown' } }))).toEqual([]);
    });

    test('command line and resume', () => {
        const req = {
            role: 'builder' as const,
            prompt: 'Do it',
            cwd: '/w',
            artifactDir: '/r',
            extraDirs: ['/repo'],
            model: 'gpt-5-codex',
            timeoutMs: 1000,
            env: {},
            project: 'p',
            task: 'T-1',
            runId: 1,
        };
        expect(codex.command(req)).toEqual({
            bin: 'codex',
            args: [
                'exec',
                '--json',
                '--skip-git-repo-check',
                '-C',
                '/w',
                '--sandbox',
                'workspace-write',
                '--add-dir',
                '/r',
                '--add-dir',
                '/repo',
                '--model',
                'gpt-5-codex',
                'Do it',
            ],
        });
        expect(codex.command({ ...req, resumeSession: 'thread-1' }).args).toEqual([
            'exec',
            '--json',
            '--skip-git-repo-check',
            '-C',
            '/w',
            '--sandbox',
            'workspace-write',
            '--add-dir',
            '/r',
            '--add-dir',
            '/repo',
            '--model',
            'gpt-5-codex',
            'resume',
            'thread-1',
            'Do it',
        ]);
        expect(codex.capabilities).toEqual({ resume: true, usage: true, streaming: true });
    });
});

test('declares where its CLI reads skills', () => {
    expect(codex.skillsDir).toBe('.codex/skills');
});
