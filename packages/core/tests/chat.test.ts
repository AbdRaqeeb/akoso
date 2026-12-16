import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineRunner, emptyUsage, newEventChannel, type RunnerEvent, type RunRequest } from '@akoso/adapter-sdk';
import { formatAgentFile, loadProject, registerProject } from '@akoso/config';
import { type Database, openDb } from '@akoso/db';
import mockRunner from '@akoso/runner-mock';
import { isAppError, runSync } from '@akoso/shared';
import {
    type ChatService,
    chatAgentFor,
    createRepositories,
    newChatService,
    newRegistry,
    newSecretServiceFromDb,
} from '../src';

let root: string;
let saved: NodeJS.ProcessEnv;
let db: Database;
let repo: string;
let requests: RunRequest[];
let service: ChatService;
let changes: number;

function sh(cwd: string, ...args: string[]) {
    const result = runSync(['git', '-C', cwd, ...args]);
    if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
}

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-chat-'));
    saved = { ...process.env };
    process.env.XDG_CONFIG_HOME = join(root, 'config');
    process.env.XDG_DATA_HOME = join(root, 'data');
    process.env.LOCALAPPDATA = join(root, 'local');
    delete process.env.AKOSO_MOCK_DELAY;
    db = openDb(join(root, 'chat.db'));
    repo = join(root, 'app');
    mkdirSync(join(repo, '.akoso'), { recursive: true });
    sh(root, 'init', '-q', '-b', 'main', repo);
    sh(repo, 'config', 'user.email', 't@example.com');
    sh(repo, 'config', 'user.name', 't');
    writeFileSync(join(repo, 'README.md'), '# app\n');
    writeFileSync(
        join(repo, '.akoso', 'config.json'),
        JSON.stringify({
            project: 'app',
            base_branch: 'main',
            tasks: { source: 'native', file: '' },
            agents: { builder: { runner: 'mock', model: '', timeout_min: 60 } },
        })
    );
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-q', '-m', 'init');
    registerProject(db, repo, 'app');

    requests = [];
    const spy = {
        ...mockRunner,
        id: 'mock',
        start(req: RunRequest) {
            requests.push(req);
            return mockRunner.start(req);
        },
    } as typeof mockRunner;
    const registry = newRegistry();
    registry.registerRunner(spy);
    registry.registerRunner({
        ...spy,
        id: 'mock-chat',
    } as typeof mockRunner);
    changes = 0;
    service = newChatService({
        chat: createRepositories(db).chat,
        registry,
        chatRoot: join(root, 'chat'),
        onChange: () => {
            changes++;
        },
    });
});

afterEach(async () => {
    await Bun.sleep(20);
    db.close(true);
    process.env = saved;
    rmSync(root, { recursive: true, force: true });
});

async function waitIdle(project = loadProject(repo), ms = 5000) {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
        const view = service.get(project);
        if (view.status !== 'running' && view.messages.every((m) => m.status !== 'running')) return view;
        await Bun.sleep(20);
    }
    throw new Error('chat turn did not finish');
}

describe('project chat', () => {
    test('uses agents.chat, falling back to the builder runner; timeout defaults to 10 minutes', () => {
        const project = loadProject(repo);
        expect(chatAgentFor(project)).toMatchObject({
            runnerId: 'mock',
            model: '',
            timeoutMin: 10,
        });
        project.agents.chat = { runner: 'mock-chat', model: 'chat-model', timeout_min: 5 };
        expect(chatAgentFor(project)).toMatchObject({
            runnerId: 'mock-chat',
            model: 'chat-model',
            timeoutMin: 5,
            timeoutMs: 300_000,
        });
    });

    test('first message sends read-only instructions; the second resumes the first session', async () => {
        const project = loadProject(repo);
        expect(service.get(project)).toMatchObject({ project: 'app', status: 'idle', messages: [], sessionId: null });

        const sent = service.send(project, '  What is in README?  ', { author: 'Ada', authorUserId: null });
        expect(sent.message).toMatchObject({
            role: 'user',
            text: 'What is in README?',
            author: 'Ada',
            status: 'done',
        });
        expect(sent.chat.status).toBe('running');
        expect(sent.chat.messages).toHaveLength(2);

        const first = await waitIdle(project);
        expect(first.status).toBe('idle');
        expect(first.messages).toHaveLength(2);
        expect(first.sessionId).toMatch(/^mock-/);
        const assistant = first.messages[1];
        if (!assistant) throw new Error('missing assistant message');
        expect(assistant).toMatchObject({ role: 'assistant', status: 'done', runner: 'mock' });
        expect(assistant.text).toContain('mock chat reply');
        expect(assistant.sessionId).toBe(first.sessionId);
        expect(assistant.costUsd).toBe(0.01);
        expect(assistant.inputTokens).toBe(10);
        expect(assistant.outputTokens).toBe(5);
        expect(assistant.events.some((e) => e.kind === 'tool' && e.text.includes('Read'))).toBe(true);
        expect(assistant.events.some((e) => e.kind === 'done')).toBe(true);
        expect(existsSync(join(root, 'chat', 'app', String(assistant.id), 'events.ndjson'))).toBe(true);
        expect(changes).toBeGreaterThan(0);

        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({ role: 'chat', cwd: repo, resumeSession: undefined });
        expect(requests[0]?.prompt).toContain('read-only');
        expect(requests[0]?.prompt).toContain('User: What is in README?');

        service.send(project, 'And what about tests?', { author: 'Ada' });
        const second = await waitIdle(project);
        expect(second.messages).toHaveLength(4);
        expect(second.sessionId).toBe(first.sessionId);
        const reply = second.messages[3];
        if (!reply) throw new Error('missing second assistant message');
        expect(reply.status).toBe('done');
        expect(reply.text).toContain(`resumed ${first.sessionId}`);
        expect(reply.sessionId).toBe(first.sessionId);
        expect(requests).toHaveLength(2);
        expect(requests[1]?.resumeSession).toBe(first.sessionId as string);
        expect(requests[1]?.prompt).toBe('And what about tests?');
    });

    test('rejects a message and a reset while a turn is running, then reset starts a fresh session', async () => {
        process.env.AKOSO_MOCK_DELAY = '0.2';
        const project = loadProject(repo);
        service.send(project, 'First', { author: 'Ada' });
        try {
            service.send(project, 'Second');
            throw new Error('expected the second message to be refused');
        } catch (error) {
            expect(isAppError(error, 'chat/conflict')).toBe(true);
        }
        try {
            service.reset(project);
            throw new Error('expected reset to be refused');
        } catch (error) {
            expect(isAppError(error, 'chat/conflict')).toBe(true);
        }
        await waitIdle(project);

        delete process.env.AKOSO_MOCK_DELAY;
        const cleared = service.reset(project);
        expect(cleared).toMatchObject({ status: 'idle', sessionId: null, messages: [], error: null });

        service.send(project, 'Start over', { author: 'Ada' });
        const fresh = await waitIdle(project);
        expect(fresh.messages).toHaveLength(2);
        expect(requests).toHaveLength(2);
        expect(requests[1]?.resumeSession).toBeUndefined();
        expect(requests[1]?.prompt).toContain('read-only');
        expect(requests[1]?.prompt).toContain('User: Start over');
    });

    test('empty messages are refused and unknown runners are reported', () => {
        const project = loadProject(repo);
        try {
            service.send(project, '   ');
            throw new Error('expected empty message to fail');
        } catch (error) {
            expect(isAppError(error, 'chat/invalid')).toBe(true);
        }
        project.agents.chat = { runner: 'no-such-runner', model: '', timeout_min: 10 };
        try {
            service.send(project, 'Hello');
            throw new Error('expected unknown runner to fail');
        } catch (error) {
            expect(isAppError(error, 'chat/invalid')).toBe(true);
            expect(String((error as Error).message)).toContain('unknown runner');
        }
        expect(service.get(project).messages).toHaveLength(0);
    });
});

test('injects project secrets into chat spawn env and masks reply, events and event files', async () => {
    const secret = 'chat-secret-value-42';
    await newSecretServiceFromDb({ DB: db }).set({ project: 'app', name: 'MY_SECRET', value: secret });
    mkdirSync(join(repo, '.akoso', 'agents'), { recursive: true });
    writeFileSync(
        join(repo, '.akoso', 'agents', 'chat.md'),
        formatAgentFile({
            role: 'chat',
            runner: 'secret-chat',
            model: '',
            skills: [],
            manager: null,
            timeout_min: 5,
            mcp: {
                docs: {
                    command: 'docs-mcp',
                    args: ['--token', `\${secret:MY_SECRET}`],
                    env: { DOCS_TOKEN: `\${secret:MY_SECRET}` },
                },
            },
            instructions: 'Be helpful.',
        })
    );
    let seenEnv: Record<string, string> | undefined;
    let seenMcp: RunRequest['mcp'];
    const runner = defineRunner({
        id: 'secret-chat',
        displayName: 'Secret chat',
        capabilities: { resume: false, usage: false, streaming: true },
        checkEnv: async () => ({ ok: true, location: 'test', problems: [] }),
        start(req) {
            seenEnv = req.env;
            seenMcp = req.mcp;
            const channel = newEventChannel<RunnerEvent>();
            queueMicrotask(() => {
                channel.push({
                    type: 'tool_call',
                    name: 'Bash',
                    summary: `run ${secret}`,
                    input: { command: `echo ${secret}` },
                });
                channel.push({ type: 'text', text: `hello ${secret} end` });
                channel.end();
            });
            return {
                events: channel,
                result: Promise.resolve({
                    ok: true,
                    exitCode: 0,
                    finalText: `hello ${secret} end`,
                    usage: emptyUsage(),
                }),
                stop() {},
            };
        },
    });
    const registry = newRegistry();
    registry.registerRunner(runner);
    const chatService = newChatService({
        chat: createRepositories(db).chat,
        registry,
        secrets: newSecretServiceFromDb({ DB: db }),
        chatRoot: join(root, 'chat-secret'),
        onChange: () => {},
    });
    const project = loadProject(repo);
    project.agents.chat = { runner: 'secret-chat', model: '', timeout_min: 5 };
    chatService.send(project, 'use the secret', { author: 'Ada' });
    let view = chatService.get(project);
    const deadline = Date.now() + 5000;
    while (
        Date.now() < deadline &&
        (view.status === 'running' || view.messages.some((message) => message.status === 'running'))
    ) {
        await Bun.sleep(10);
        view = chatService.get(project);
    }
    expect(seenEnv?.MY_SECRET).toBe(secret);
    expect(seenEnv?.AKOSO_PROJECT).toBe('app');
    expect(seenMcp).toEqual({
        docs: {
            command: 'docs-mcp',
            args: ['--token', secret],
            env: { DOCS_TOKEN: secret },
        },
    });
    const assistant = view.messages[1];
    if (!assistant) throw new Error('missing assistant message');
    expect(assistant.status).toBe('done');
    expect(assistant.text).toBe('hello *** end');
    expect(assistant.text).not.toContain(secret);
    expect(assistant.error).toBeNull();
    expect(JSON.stringify(assistant.events)).not.toContain(secret);
    expect(JSON.stringify(assistant.events)).toContain('***');
    const file = join(root, 'chat-secret', 'app', String(assistant.id), 'events.ndjson');
    const raw = readFileSync(file, 'utf8');
    expect(raw).not.toContain(secret);
    expect(raw).toContain('***');
});
