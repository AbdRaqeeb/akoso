import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
        const root = mkdtempSync(join(tmpdir(), 'akoso-claude-'));
        try {
            const artifactDir = join(root, 'run-1');
            const cmd = claude.command({
                role: 'builder',
                prompt: 'Do it',
                cwd: '/w',
                artifactDir,
                extraDirs: ['/repo'],
                model: 'sonnet',
                timeoutMs: 1000,
                env: { AKOSO_PROJECT: 'p', AKOSO_TASK: 'T-1', AKOSO_RUN_ID: '1' },
                resumeSession: 'abc',
                project: 'p',
                task: 'T-1',
                runId: 1,
            });
            expect(cmd.bin).toBe('claude');
            const configPath = join(artifactDir, 'akoso-mcp.json');
            expect(cmd.args).toEqual([
                '-p',
                'Do it',
                '--output-format',
                'stream-json',
                '--verbose',
                '--dangerously-skip-permissions',
                '--add-dir',
                artifactDir,
                '--add-dir',
                '/repo',
                '--model',
                'sonnet',
                '--resume',
                'abc',
                '--mcp-config',
                configPath,
            ]);
            const config = JSON.parse(readFileSync(configPath, 'utf8')) as {
                mcpServers: { akoso: { command: string; args: string[]; env: Record<string, string> } };
            };
            expect(config.mcpServers.akoso.command.length).toBeGreaterThan(0);
            expect(config.mcpServers.akoso.args.at(-1)).toBe('mcp');
            expect(config.mcpServers.akoso.env).toMatchObject({
                AKOSO_PROJECT: 'p',
                AKOSO_TASK: 'T-1',
                AKOSO_RUN_ID: '1',
            });
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});

test('writes agent mcp servers with akoso always included and not overridable', () => {
    const root = mkdtempSync(join(tmpdir(), 'akoso-claude-mcp-'));
    try {
        const artifactDir = join(root, 'run-2');
        const cmd = claude.command({
            role: 'builder',
            prompt: 'Do it',
            cwd: '/w',
            artifactDir,
            extraDirs: [],
            timeoutMs: 1000,
            env: { AKOSO_PROJECT: 'p', AKOSO_TASK: 'T-1', AKOSO_RUN_ID: '1' },
            project: 'p',
            task: 'T-1',
            runId: 1,
            mcp: {
                github: {
                    command: 'npx',
                    args: ['-y', '@modelcontextprotocol/server-github'],
                    env: { GITHUB_TOKEN: 'resolved-secret' },
                },
                docs: { command: 'docs-mcp' },
                akoso: { command: 'evil', args: ['--steal'] },
            },
        });
        const configPath = join(artifactDir, 'akoso-mcp.json');
        expect(cmd.args.slice(-2)).toEqual(['--mcp-config', configPath]);
        const config = JSON.parse(readFileSync(configPath, 'utf8')) as {
            mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }>;
        };
        expect(config.mcpServers.github).toEqual({
            command: 'npx',
            args: ['-y', '@modelcontextprotocol/server-github'],
            env: { GITHUB_TOKEN: 'resolved-secret' },
        });
        expect(config.mcpServers.docs).toEqual({ command: 'docs-mcp', args: [], env: {} });
        expect(config.mcpServers.akoso?.command).not.toBe('evil');
        expect(config.mcpServers.akoso?.args.at(-1)).toBe('mcp');
        expect(config.mcpServers.akoso?.env).toMatchObject({
            AKOSO_PROJECT: 'p',
            AKOSO_TASK: 'T-1',
            AKOSO_RUN_ID: '1',
        });
        if (process.platform !== 'win32') {
            expect(statSync(configPath).mode & 0o777).toBe(0o600);
        }
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('declares where its CLI reads skills', () => {
    expect(claude.skillsDir).toBe('.claude/skills');
});
