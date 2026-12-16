import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerProject } from '@akoso/config';
import { newRegistry } from '@akoso/core';
import claudeRunner, { createClaudeSessions } from '../../../../adapters/runners/claude/src/index';
import { newTestServer, TEST_ADMIN } from '../utils/server';

let server: Awaited<ReturnType<typeof newTestServer>>;
let originalEnv: Record<string, string | undefined>;
let home: string;
let counter: string;
let alphaPath: string;
let betaPath: string;
let alphaTranscript: string;

function writeTranscript(projectKey: string, id: string, lines: unknown[]): string {
    const dir = join(home, '.claude', 'projects', projectKey);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${id}.jsonl`);
    writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`);
    return file;
}

function makeRepo(name: string): string {
    const path = join(server.dir, 'repos', name);
    mkdirSync(join(path, '.git'), { recursive: true });
    return path;
}

beforeEach(async () => {
    originalEnv = {
        HOME: process.env.HOME,
        USERPROFILE: process.env.USERPROFILE,
        PATH: process.env.PATH,
        XDG_DATA_HOME: process.env.XDG_DATA_HOME,
    };
    const registry = newRegistry();
    server = await newTestServer({ registry });

    home = join(server.dir, 'home');
    mkdirSync(home, { recursive: true });
    process.env.HOME = home;
    process.env.USERPROFILE = home;

    alphaPath = makeRepo('alpha');
    betaPath = makeRepo('beta');
    registerProject(server.db, alphaPath, 'alpha');
    registerProject(server.db, betaPath, 'beta');

    const unregistered = join(server.dir, 'repos', 'outside');
    mkdirSync(join(unregistered, '.git'), { recursive: true });
    const notGit = join(server.dir, 'repos', 'plain');
    mkdirSync(notGit, { recursive: true });
    const managed = join(home, '.local', 'share', 'akoso', 'worktrees', 'alpha', 'task-1');
    mkdirSync(join(managed, '.git'), { recursive: true });

    alphaTranscript = writeTranscript('-tmp-alpha', 'alpha-1', [
        {
            type: 'assistant',
            timestamp: '2026-12-15T10:00:01Z',
            cwd: alphaPath,
            gitBranch: 'main',
            message: {
                model: 'claude-sonnet-5-5',
                usage: {
                    input_tokens: 10,
                    cache_creation_input_tokens: 5,
                    cache_read_input_tokens: 100,
                    output_tokens: 20,
                },
                content: [
                    { type: 'text', text: 'Reading the note  now' },
                    { type: 'tool_use', name: 'Bash', input: { command: 'bun test' } },
                ],
            },
        },
        {
            type: 'user',
            timestamp: '2026-12-15T10:00:02Z',
            cwd: alphaPath,
            message: { content: [{ type: 'text', text: 'Please  fix it' }] },
        },
    ]);
    writeTranscript('-tmp-beta', 'beta-1', [
        {
            type: 'assistant',
            timestamp: '2026-12-15T10:05:00Z',
            cwd: betaPath,
            message: { model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'beta work' }] },
        },
    ]);
    writeTranscript('-tmp-outside', 'unreg-1', [
        {
            type: 'assistant',
            timestamp: '2026-12-15T10:06:00Z',
            cwd: unregistered,
            message: { model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'outside work' }] },
        },
    ]);
    writeTranscript('-tmp-plain', 'nogit-1', [
        {
            type: 'user',
            timestamp: '2026-12-15T10:07:00Z',
            cwd: notGit,
            message: { content: 'plain folder' },
        },
    ]);
    writeTranscript('-tmp-managed', 'managed-1', [
        {
            type: 'user',
            timestamp: '2026-12-15T10:08:00Z',
            cwd: managed,
            message: { content: 'managed worktree' },
        },
    ]);
    writeTranscript('-tmp-alpha', 'ended-1', [
        {
            type: 'assistant',
            timestamp: '2026-12-14T09:00:00Z',
            cwd: alphaPath,
            message: { model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'old session' }] },
        },
    ]);
    writeTranscript(
        '-tmp-alpha',
        'many-events',
        Array.from({ length: 130 }, (_, i) => ({
            type: 'user',
            timestamp: '2026-12-15T11:00:00Z',
            cwd: alphaPath,
            message: { content: `m${i}` },
        }))
    );

    const agentsFile = join(server.dir, 'agents.json');
    writeFileSync(
        agentsFile,
        JSON.stringify([
            {
                sessionId: 'alpha-1',
                name: 'alpha work',
                pid: 4321,
                kind: 'interactive',
                status: 'busy',
                startedAt: '2026-12-15T10:00:00Z',
                cwd: alphaPath,
            },
            {
                sessionId: 'beta-1',
                name: 'beta work',
                status: 'idle',
                startedAt: '2026-12-15T10:05:00Z',
                cwd: betaPath,
            },
            {
                sessionId: 'unreg-1',
                name: 'outside work',
                status: 'idle',
                cwd: unregistered,
            },
            {
                sessionId: 'nogit-1',
                name: 'plain folder',
                status: 'idle',
                cwd: notGit,
            },
            {
                sessionId: 'managed-1',
                name: 'managed worktree',
                status: 'busy',
                cwd: managed,
            },
        ])
    );

    counter = join(server.dir, 'claude-calls');
    const fakeScript = join(server.dir, 'fake-claude.mjs');
    writeFileSync(
        fakeScript,
        [
            "import { appendFileSync, readFileSync } from 'node:fs';",
            `appendFileSync(${JSON.stringify(counter)}, 'x');`,
            `process.stdout.write(readFileSync(${JSON.stringify(agentsFile)}, 'utf8'));`,
        ].join('\n')
    );
    const sessions = createClaudeSessions({ home, bin: [process.execPath, fakeScript] });
    registry.registerRunner({ ...claudeRunner, sessions: () => sessions });
});

afterEach(() => {
    server.close();
    rmSync(server.dir, { recursive: true, force: true });
    for (const [key, value] of Object.entries(originalEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
});

const call = (method: string, path: string, init: { headers?: Record<string, string> } = {}) =>
    server.call(method, path, undefined, init);

describe('external sessions API', () => {
    test('lists live sessions matched to projects, unregistered separately, and parses transcripts', async () => {
        const list = await call('GET', '/api/sessions');
        expect(list.status).toBe(200);
        const data = list.body.data as {
            sessions: Record<string, unknown>[];
            unregistered: Record<string, unknown>[];
        };
        const alpha = data.sessions.find((s) => s.id === 'alpha-1');
        expect(alpha).toMatchObject({
            runner: 'claude',
            runnerName: 'Claude Code',
            project: 'alpha',
            name: 'alpha work',
            pid: 4321,
            status: 'busy',
            busy: true,
            live: true,
            cwd: alphaPath,
            branch: 'main',
            model: 'claude-sonnet-5-5',
            tokensIn: 115,
            tokensOut: 20,
            cacheRead: 100,
            lastText: 'Reading the note now',
            lastTool: 'Bash bun test',
        });
        expect(data.sessions.map((s) => s.id).sort()).toEqual(['alpha-1', 'beta-1']);
        expect(data.unregistered.map((s) => s.id)).toEqual(['unreg-1']);
        expect(data.unregistered[0]).toMatchObject({ project: null, cwd: join(server.dir, 'repos', 'outside') });

        // Second list and detail reuse the 15s `claude agents` cache.
        await call('GET', '/api/sessions');
        expect(readFileSync(counter, 'utf8')).toBe('x');

        const detail = await call('GET', '/api/sessions/alpha-1');
        expect(detail.status).toBe(200);
        expect(detail.body.data).toMatchObject({ id: 'alpha-1', project: 'alpha', tokensIn: 115 });
        expect(detail.body.data.events).toEqual([
            { ts: '2026-12-15T10:00:01Z', role: 'assistant', text: 'Reading the note now' },
            { ts: '2026-12-15T10:00:01Z', role: 'tool', text: 'Bash bun test' },
            { ts: '2026-12-15T10:00:02Z', role: 'user', text: 'Please fix it' },
        ]);
        expect(readFileSync(counter, 'utf8')).toBe('x');

        // A new transcript line is picked up incrementally.
        appendFileSync(
            alphaTranscript,
            `${JSON.stringify({
                type: 'assistant',
                timestamp: '2026-12-15T10:00:03Z',
                cwd: alphaPath,
                message: { content: [{ type: 'text', text: 'Done now' }] },
            })}\n`
        );
        const updated = await call('GET', '/api/sessions/alpha-1');
        expect((updated.body.data.events as { text: string }[]).at(-1)?.text).toBe('Done now');
    });

    test('reads ended sessions from the transcript, caps events at 120, and 404s missing ids', async () => {
        const ended = await call('GET', '/api/sessions/ended-1');
        expect(ended.status).toBe(200);
        expect(ended.body.data).toMatchObject({ id: 'ended-1', status: 'ended', project: 'alpha' });
        expect(ended.body.data.events[0]).toMatchObject({ role: 'assistant', text: 'old session' });

        const many = await call('GET', '/api/sessions/many-events');
        expect(many.status).toBe(200);
        const events = many.body.data.events as { text: string }[];
        expect(events).toHaveLength(120);
        expect(events[0]?.text).toBe('m10');
        expect(events.at(-1)?.text).toBe('m129');

        expect((await call('GET', '/api/sessions/nope')).status).toBe(404);
        expect((await call('GET', '/api/sessions/managed-1')).status).toBe(404);
        expect((await call('GET', '/api/sessions/..%2Falpha-1')).status).toBe(404);
    });

    test('filters sessions by project query and enforces project access', async () => {
        const alpha = await call('GET', '/api/sessions?project=alpha');
        expect(alpha.status).toBe(200);
        expect((alpha.body.data.sessions as { id: string }[]).map((s) => s.id)).toEqual(['alpha-1']);
        expect(alpha.body.data.unregistered).toEqual([]);
        expect((await call('GET', '/api/sessions?project=ghost')).status).toBe(404);

        const outsider = await server.createUser({ name: 'Out', email: 'out@example.com' });
        const outsiderList = await call('GET', '/api/sessions', { headers: { cookie: outsider.cookie } });
        expect(outsiderList.status).toBe(200);
        expect(outsiderList.body.data.sessions).toEqual([]);
        expect(outsiderList.body.data.unregistered).toEqual([]);
        expect((await call('GET', '/api/sessions/alpha-1', { headers: { cookie: outsider.cookie } })).status).toBe(404);
        expect((await call('GET', '/api/sessions/unreg-1', { headers: { cookie: outsider.cookie } })).status).toBe(404);
        expect(
            (await call('GET', '/api/sessions?project=alpha', { headers: { cookie: outsider.cookie } })).status
        ).toBe(404);

        const viewer = await server.createUser({
            name: 'Viewer',
            email: 'viewer@example.com',
            project: { name: 'alpha', role: 'viewer' },
        });
        const viewerList = await call('GET', '/api/sessions', { headers: { cookie: viewer.cookie } });
        expect(viewerList.status).toBe(200);
        expect((viewerList.body.data.sessions as { id: string }[]).map((s) => s.id)).toEqual(['alpha-1']);
        expect(viewerList.body.data.unregistered).toEqual([]);
        expect((await call('GET', '/api/sessions/alpha-1', { headers: { cookie: viewer.cookie } })).status).toBe(200);
        expect((await call('GET', '/api/sessions/beta-1', { headers: { cookie: viewer.cookie } })).status).toBe(404);
        expect((await call('GET', '/api/sessions/unreg-1', { headers: { cookie: viewer.cookie } })).status).toBe(404);
        expect((await call('GET', '/api/sessions/ended-1', { headers: { cookie: viewer.cookie } })).status).toBe(200);

        const admin = await call('GET', '/api/sessions', {
            headers: { cookie: await server.login(TEST_ADMIN.email, TEST_ADMIN.password) },
        });
        expect((admin.body.data.sessions as { id: string }[]).map((s) => s.id).sort()).toEqual(['alpha-1', 'beta-1']);
        expect(existsSync(counter)).toBe(true);
    });
});
