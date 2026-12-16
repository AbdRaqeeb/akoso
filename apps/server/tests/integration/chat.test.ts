import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerProject } from '@akoso/config';
import { newRegistry } from '@akoso/core';
import { realPath, runSync } from '@akoso/shared';
import mockRunner from '../../../../adapters/runners/mock/src/index';
import { newTestServer } from '../utils/server';

let server: Awaited<ReturnType<typeof newTestServer>>;
let requests: Parameters<typeof mockRunner.start>[0][];
let adminId: string;

function sh(cwd: string, ...args: string[]) {
    const result = runSync(['git', '-C', cwd, ...args]);
    if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
}

function addRepo(name: string, agents?: Record<string, unknown>): string {
    const repo = join(server.dir, 'repos', name);
    mkdirSync(join(repo, '.akoso'), { recursive: true });
    sh(server.dir, 'init', '-q', '-b', 'main', repo);
    sh(repo, 'config', 'user.email', 'test@example.com');
    sh(repo, 'config', 'user.name', 'Test');
    writeFileSync(join(repo, 'README.md'), '# app\n');
    const config = {
        project: name,
        base_branch: 'main',
        worktree_root: join(server.dir, 'worktrees', name),
        tasks: { source: 'native', file: '' },
        agents: agents ?? { builder: { runner: 'mock', model: '', timeout_min: 1 } },
        commands: { setup: [], checks: [], pre_merge: [], check_timeout_min: 1 },
        limits: { fix_rounds: 0, auto_merge: false, requeue_attempts: 0 },
        isolation: { env_script: '' },
        push: { enabled: false, remote: 'origin', branch: '', no_verify: true },
    };
    writeFileSync(join(repo, '.akoso', 'config.json'), `${JSON.stringify(config, null, 4)}\n`);
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-q', '-m', 'init');
    registerProject(server.db, repo, name);
    return repo;
}

interface ChatMessageView {
    id: number;
    role: string;
    text: string;
    status: string;
    events: { kind: string; text: string }[];
    costUsd: number;
    inputTokens: number;
    sessionId: string | null;
}

interface ChatView {
    project: string;
    status: string;
    sessionId: string | null;
    runner: string;
    model: string;
    messages: ChatMessageView[];
}

async function waitChat(path: string, headers: Record<string, string> = {}, ms = 5000): Promise<ChatView> {
    const deadline = Date.now() + ms;
    let last: Awaited<ReturnType<typeof server.call>> | undefined;
    while (Date.now() < deadline) {
        last = await server.call('GET', path, undefined, { headers });
        const data = last.body.data as ChatView | undefined;
        if (data?.status && data.status !== 'running' && data.messages?.every((m) => m.status !== 'running')) {
            return data;
        }
        await Bun.sleep(20);
    }
    throw new Error(`chat did not settle: ${JSON.stringify(last?.body)}`);
}

beforeEach(async () => {
    requests = [];
    const spy = {
        ...mockRunner,
        id: 'mock',
        start(req: Parameters<typeof mockRunner.start>[0]) {
            requests.push(req);
            return mockRunner.start(req);
        },
    } as typeof mockRunner;
    const registry = newRegistry();
    registry.registerRunner(spy);
    server = await newTestServer({ registry });
    const admin = server.authAdmin.users().find((u) => u.email === 'ada@example.com');
    adminId = admin?.id ?? '';
});

afterEach(() => {
    server.close();
    rmSync(server.dir, { recursive: true, force: true });
});

describe('chat API', () => {
    test('stores messages, streams changes, resumes the session on the second message, and resets', async () => {
        const repo = addRepo('app');
        const path = '/api/projects/app/chat';
        const seen: number[] = [];
        const unsubscribe = server.feed.subscribe((version) => seen.push(version));

        const empty = await server.call('GET', path);
        expect(empty.status).toBe(200);
        expect(empty.body.data).toMatchObject({
            project: 'app',
            status: 'idle',
            sessionId: null,
            messages: [],
            runner: 'mock',
        });

        expect((await server.call('POST', path, { message: '   ' })).status).toBe(400);
        expect((await server.call('POST', path, { message: 'x'.repeat(20_001) })).status).toBe(400);

        const sent = await server.call('POST', path, { message: 'What is in README?' });
        expect(sent.status).toBe(202);
        expect(sent.body.data.message).toMatchObject({
            role: 'user',
            text: 'What is in README?',
            author: 'Ada',
            status: 'done',
        });
        expect(sent.body.data.chat.messages).toHaveLength(2);

        const first = await waitChat(path);
        expect(first).toMatchObject({ project: 'app', status: 'idle' });
        const messages = first.messages as {
            id: number;
            role: string;
            text: string;
            status: string;
            events: { kind: string; text: string }[];
            costUsd: number;
            inputTokens: number;
            sessionId: string | null;
        }[];
        expect(messages).toHaveLength(2);
        const sessionId = first.sessionId as string;
        expect(sessionId).toMatch(/^mock-/);
        expect(messages[1]).toMatchObject({
            role: 'assistant',
            status: 'done',
            costUsd: 0.01,
            inputTokens: 10,
            sessionId,
        });
        expect(messages[1]?.text).toContain('mock chat reply');
        expect(messages[1]?.events.some((e) => e.kind === 'tool' && e.text.includes('Read'))).toBe(true);
        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({ role: 'chat', cwd: realPath(repo), resumeSession: undefined });
        expect(requests[0]?.prompt).toContain('read-only');
        expect(requests[0]?.prompt).toContain('User: What is in README?');

        const secondSend = await server.call('POST', path, { message: 'And tests?' });
        expect(secondSend.status).toBe(202);
        const second = await waitChat(path);
        const after = second.messages as typeof messages;
        expect(after).toHaveLength(4);
        expect(second.sessionId).toBe(sessionId);
        expect(after[3]?.text).toContain(`resumed ${sessionId}`);
        expect(after[3]?.sessionId).toBe(sessionId);
        expect(requests).toHaveLength(2);
        expect(requests[1]?.resumeSession).toBe(sessionId);
        expect(requests[1]?.prompt).toBe('And tests?');

        expect(seen.length).toBeGreaterThan(1);
        unsubscribe();

        const reset = await server.call('DELETE', path);
        expect(reset.status).toBe(200);
        expect(reset.body.data).toMatchObject({ status: 'idle', sessionId: null, messages: [] });

        await server.call('POST', path, { message: 'Fresh start' });
        await waitChat(path);
        expect(requests).toHaveLength(3);
        expect(requests[2]?.resumeSession).toBeUndefined();
        expect(requests[2]?.prompt).toContain('read-only');

        const activity = server.repo.activity.list({ project: 'app' });
        expect(activity.some((a) => a.kind === 'chat.sent' && a.actor === adminId)).toBe(true);
        expect(activity.some((a) => a.kind === 'chat.reset' && a.actor === adminId)).toBe(true);
        const userRow = server.db
            .query("SELECT author, author_user_id, role FROM chat_messages WHERE role = 'user' ORDER BY id LIMIT 1")
            .get() as { author: string; author_user_id: string; role: string };
        expect(userRow).toMatchObject({ author: 'Ada', author_user_id: adminId, role: 'user' });
    });

    test('uses agents.chat when configured and runs in the main checkout', async () => {
        const repo = addRepo('app', {
            builder: { runner: 'not-registered', model: '', timeout_min: 1 },
            chat: { runner: 'mock', model: 'chat-model', timeout_min: 5 },
        });
        const path = '/api/projects/app/chat';
        const sent = await server.call('POST', path, { message: 'Hello' });
        expect(sent.status).toBe(202);
        const view = await waitChat(path);
        expect(view).toMatchObject({ status: 'idle', runner: 'mock', model: 'chat-model' });
        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({ cwd: realPath(repo), model: 'chat-model', role: 'chat' });
    });

    test('viewers read, members send/reset, set only viewers get 403 and non-members get 404', async () => {
        addRepo('app');
        const path = '/api/projects/app/chat';
        const viewer = await server.createUser({
            name: 'Vera',
            email: 'vera@example.com',
            project: { name: 'app', role: 'viewer' },
        });
        const member = await server.createUser({
            name: 'Miles',
            email: 'miles@example.com',
            project: { name: 'app', role: 'member' },
        });
        const outsider = await server.createUser({ name: 'Otto', email: 'otto@example.com' });
        const as = (cookie: string) => (method: string, path: string, json?: unknown) =>
            server.call(method, path, json, { headers: { cookie } });
        const asViewer = as(viewer.cookie);
        const asMember = as(member.cookie);
        const asOutsider = as(outsider.cookie);

        expect((await asViewer('GET', path)).status).toBe(200);
        expect((await asViewer('POST', path, { message: 'Hi' })).status).toBe(403);
        expect((await asViewer('DELETE', path)).status).toBe(403);
        expect((await asOutsider('GET', path)).status).toBe(404);
        expect((await asOutsider('POST', path, { message: 'Hi' })).status).toBe(404);
        expect((await asOutsider('DELETE', path)).status).toBe(404);

        const sent = await asMember('POST', path, { message: 'Hello from Miles' });
        expect(sent.status).toBe(202);
        const view = await waitChat(path, { cookie: member.cookie });
        expect(view.messages).toHaveLength(2);
        expect(requests[0]?.prompt).toContain('User: Hello from Miles');
        const userRow = server.db
            .query("SELECT author, author_user_id FROM chat_messages WHERE role = 'user' ORDER BY id DESC LIMIT 1")
            .get() as { author: string; author_user_id: string } | null;
        expect(userRow).toEqual({ author: 'Miles', author_user_id: member.id });

        const cleared = await asMember('DELETE', path);
        expect(cleared.status).toBe(200);
        expect(cleared.body.data.messages).toEqual([]);

        const activity = server.repo.activity.list({ project: 'app' });
        expect(activity.some((a) => a.kind === 'chat.sent' && a.actor === member.id)).toBe(true);
        expect(activity.some((a) => a.kind === 'chat.reset' && a.actor === member.id)).toBe(true);
    });
});
