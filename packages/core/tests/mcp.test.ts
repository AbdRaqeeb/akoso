import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineRunner, emptyUsage, newEventChannel, type RunnerEvent, type RunRequest } from '@akoso/adapter-sdk';
import { type Database, openDb } from '@akoso/db';
import { isAppError, nowIso } from '@akoso/shared';
import { newRunRepository, newSecretServiceFromDb, readEvents, resolveMcpServers, runAgentSession } from '../src';

let root: string;
let saved: NodeJS.ProcessEnv;
let db: Database;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-mcp-'));
    saved = { ...process.env };
    process.env.XDG_CONFIG_HOME = join(root, 'config');
    process.env.XDG_DATA_HOME = join(root, 'data');
    process.env.XDG_STATE_HOME = join(root, 'state');
    process.env.LOCALAPPDATA = join(root, 'local');
    db = openDb(join(root, 'test.db'));
    const now = nowIso();
    db.run('INSERT INTO projects (name, path, created_at, updated_at) VALUES (?, ?, ?, ?)', ['app', root, now, now]);
});

afterEach(() => {
    db.close(true);
    process.env = saved;
    rmSync(root, { recursive: true, force: true });
});

function expectAppError(fn: () => unknown, code: string, message?: RegExp): void {
    try {
        fn();
        throw new Error(`expected ${code}`);
    } catch (error) {
        expect(isAppError(error)).toBe(true);
        expect((error as { code?: string }).code).toBe(code);
        if (message) expect(String((error as Error).message)).toMatch(message);
    }
}

describe('MCP server resolution', () => {
    test('interpolates exact and embedded secret references in command, args and env values', () => {
        const resolved = resolveMcpServers(
            {
                github: {
                    command: `\${secret:BIN}`,
                    args: ['-y', 'server', `token=\${secret:TOKEN}`, `\${secret:TOKEN}/\${secret:TOKEN}`],
                    env: { GITHUB_TOKEN: `\${secret:TOKEN}`, PLAIN: 'unchanged' },
                },
                bare: { command: 'docs-mcp', args: ['--port', '8080'] },
            },
            { BIN: 'npx', TOKEN: 's3cr3t' },
            { project: 'app', agent: 'special' }
        );
        expect(resolved).toEqual({
            github: {
                command: 'npx',
                args: ['-y', 'server', 'token=s3cr3t', 's3cr3t/s3cr3t'],
                env: { GITHUB_TOKEN: 's3cr3t', PLAIN: 'unchanged' },
            },
            bare: { command: 'docs-mcp', args: ['--port', '8080'] },
        });
        expect(resolveMcpServers(undefined, {})).toEqual({});
        expect(resolveMcpServers({}, {})).toEqual({});
    });

    test('rejects missing secrets, reserved akoso and invalid shapes clearly', () => {
        expectAppError(
            () =>
                resolveMcpServers(
                    { github: { command: 'npx', env: { TOKEN: `\${secret:MISSING_TOKEN}` } } },
                    {},
                    { project: 'app', agent: 'special' }
                ),
            'secret/not-found',
            /github.*special.*MISSING_TOKEN/
        );
        expect(() => resolveMcpServers({ akoso: { command: 'fake' } }, {})).toThrow(/reserved/);
        expect(() => resolveMcpServers({ AKOSO: { command: 'fake' } }, {})).toThrow(/reserved/);
        expect(() => resolveMcpServers({ 'bad name': { command: 'x' } }, {})).toThrow(/invalid MCP server name/);
        expect(() => resolveMcpServers({ bad: { command: '' } }, {})).toThrow(/non-empty command/);
        expect(() => resolveMcpServers({ bad: { command: 'x', args: [1 as unknown as string] } }, {})).toThrow(
            /args must be a list of strings/
        );
    });

    test('runAgentSession passes resolved servers to the runner and never leaks secret values', async () => {
        const secret = 'mcp-secret-token-12345';
        await newSecretServiceFromDb({ DB: db }).set({ project: 'app', name: 'MCP_TOKEN', value: secret });
        const runs = newRunRepository({ DB: db });
        const run = runs.create({ project: 'app', task: 'T-1', state: 'running', step: 'building' });
        let seen: RunRequest | undefined;
        const runner = defineRunner({
            id: 'recording-mcp',
            displayName: 'Recording MCP',
            capabilities: { resume: false, usage: false, streaming: true },
            checkEnv: async () => ({ ok: true, location: 'test', problems: [] }),
            start(req) {
                seen = req;
                const channel = newEventChannel<RunnerEvent>();
                queueMicrotask(() => {
                    channel.push({
                        type: 'tool_call',
                        name: 'mcp_call',
                        summary: `call with ${secret}`,
                        input: { authorization: `Bearer ${secret}` },
                    });
                    channel.push({ type: 'text', text: `done ${secret}` });
                    channel.end();
                });
                return {
                    events: channel,
                    result: Promise.resolve({
                        ok: true,
                        exitCode: 0,
                        finalText: `done ${secret}`,
                        usage: emptyUsage(),
                    }),
                    stop() {},
                };
            },
        });
        const artifactDir = join(root, 'artifacts', 'run-1');
        const result = await runAgentSession(db, {
            run,
            role: 'builder',
            agent: 'special',
            runner,
            prompt: 'go',
            cwd: root,
            artifactDir,
            extraDirs: [],
            timeoutMs: 1000,
            env: {},
            mcp: {
                github: {
                    command: 'npx',
                    args: ['-y', 'server', '--token', `\${secret:MCP_TOKEN}`],
                    env: { GITHUB_TOKEN: `\${secret:MCP_TOKEN}` },
                },
            },
        });
        expect(result.ok).toBe(true);
        expect(result.finalText).toBe('done ***');
        expect(seen?.mcp).toEqual({
            github: {
                command: 'npx',
                args: ['-y', 'server', '--token', secret],
                env: { GITHUB_TOKEN: secret },
            },
        });
        const events = readEvents(artifactDir);
        expect(JSON.stringify(events)).not.toContain(secret);
        expect(JSON.stringify(events)).toContain('***');
        expect(readFileSync(join(artifactDir, 'events.ndjson'), 'utf8')).not.toContain(secret);
        const stored = runs.get(run.id);
        expect(JSON.stringify(stored)).not.toContain(secret);
    });

    test('runAgentSession fails before spawning when a referenced secret is missing', async () => {
        const runs = newRunRepository({ DB: db });
        const run = runs.create({ project: 'app', task: 'T-1', state: 'running', step: 'building' });
        let started = false;
        const runner = defineRunner({
            id: 'never',
            displayName: 'Never',
            capabilities: { resume: false, usage: false, streaming: true },
            checkEnv: async () => ({ ok: true, location: 'test', problems: [] }),
            start() {
                started = true;
                throw new Error('should not start');
            },
        });
        let caught: unknown;
        try {
            await runAgentSession(db, {
                run,
                role: 'builder',
                agent: 'special',
                runner,
                prompt: 'go',
                cwd: root,
                artifactDir: join(root, 'artifacts', 'run-2'),
                extraDirs: [],
                timeoutMs: 1000,
                env: {},
                mcp: { docs: { command: 'docs-mcp', env: { TOKEN: `\${secret:NOPE}` } } },
            });
        } catch (error) {
            caught = error;
        }
        expect(isAppError(caught, 'secret/not-found')).toBe(true);
        expect(String((caught as Error).message)).toMatch(/docs.*special.*NOPE/);
        expect(started).toBe(false);
    });
});
