import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerProject } from '@akoso/config';
import { killTree, pidAlive, runSync } from '@akoso/shared';
import { newTestServer } from '../utils/server';

let server: Awaited<ReturnType<typeof newTestServer>>;

function sh(cwd: string, ...args: string[]) {
    const result = runSync(['git', '-C', cwd, ...args]);
    if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
}

async function freePort(): Promise<number> {
    const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
    const port = probe.port;
    probe.stop(true);
    if (typeof port !== 'number') throw new Error('could not pick a free port');
    return port;
}

function previewCommand(port: number): string {
    return `bun -e "Bun.serve({port: ${port}, fetch: () => new Response('ok')})"`;
}

function addRepo(name: string, port?: number): string {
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
        agents: {
            builder: { runner: 'mock', model: '', timeout_min: 1 },
            verifier: { runner: 'mock', model: '', timeout_min: 1 },
            researcher: { runner: 'mock', model: '', timeout_min: 1 },
        },
        commands: { setup: [], checks: [], pre_merge: [], check_timeout_min: 1 },
        limits: { fix_rounds: 0, auto_merge: false, requeue_attempts: 0 },
        isolation: { env_script: '' },
        push: { enabled: false, remote: 'origin', branch: '', no_verify: true },
        ...(port === undefined
            ? {}
            : {
                  preview: {
                      command: previewCommand(port),
                      url: `http://localhost:${port}`,
                      port,
                      cwd: '.',
                      env_script: true,
                  },
              }),
    };
    writeFileSync(join(repo, '.akoso', 'config.json'), `${JSON.stringify(config, null, 4)}\n`);
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-q', '-m', 'init');
    registerProject(server.db, repo, name);
    return repo;
}

async function fetchOk(port: number): Promise<string> {
    let last = '';
    for (let i = 0; i < 60; i++) {
        try {
            const res = await fetch(`http://127.0.0.1:${port}/`);
            if (res.ok) return await res.text();
            last = `status ${res.status}`;
        } catch (error) {
            last = String(error);
        }
        await Bun.sleep(100);
    }
    throw new Error(`preview server did not answer: ${last}`);
}

async function waitFor(check: () => boolean, ms = 5000): Promise<boolean> {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
        if (check()) return true;
        await Bun.sleep(50);
    }
    return check();
}

beforeEach(async () => {
    server = await newTestServer();
});

afterEach(async () => {
    try {
        const rows = server.db.query('SELECT pid FROM previews').all() as { pid: number | null }[];
        for (const row of rows) {
            if (row.pid && pidAlive(row.pid)) killTree(row.pid, true);
        }
    } catch {
        // database was closed by a failed setup
    }
    await Bun.sleep(100);
    server.close();
    rmSync(server.dir, { recursive: true, force: true });
});

describe('preview API', () => {
    test('status, start, log tail, stop and restart run the configured dev server', async () => {
        const port = await freePort();
        addRepo('app', port);
        const path = '/api/projects/app/preview';

        const before = await server.call('GET', path);
        expect(before.status).toBe(200);
        expect(before.body.data).toMatchObject({
            project: 'app',
            configured: true,
            port,
            command: previewCommand(port),
            running: false,
            status: 'stopped',
            pid: null,
        });
        expect(before.body.data.log).toBe('');

        const started = await server.call('POST', path, { action: 'start' });
        expect(started.status).toBe(200);
        expect(started.body.data).toMatchObject({
            port,
            portOpen: true,
            pidAlive: true,
            running: true,
            status: 'running',
        });
        expect(started.body.data.pid).toBeGreaterThan(0);
        expect(started.body.data.log).toContain('Bun.serve');
        expect(existsSync(started.body.data.logPath)).toBe(true);
        expect(await fetchOk(port)).toBe('ok');

        const logPath = started.body.data.logPath as string;
        appendFileSync(logPath, '\x1b[31mhello\x1b[0m\nsecond line\n');
        const tail = await server.call('GET', `${path}?lines=2`);
        expect(tail.status).toBe(200);
        expect(tail.body.data.log).toBe('hello\nsecond line');
        expect(tail.body.data.highlights).toEqual([]);
        expect((await server.call('GET', `${path}?lines=0`)).status).toBe(400);

        const firstPid = started.body.data.pid as number;
        const stopped = await server.call('POST', path, { action: 'stop' });
        expect(stopped.status).toBe(200);
        expect(stopped.body.data).toMatchObject({
            running: false,
            portOpen: false,
            status: 'stopped',
            pid: null,
        });
        expect(await waitFor(() => !pidAlive(firstPid))).toBe(true);

        const again = await server.call('POST', path, { action: 'start' });
        expect(again.status).toBe(200);
        expect(again.body.data.running).toBe(true);
        const secondPid = again.body.data.pid as number;
        expect(secondPid).not.toBe(firstPid);
        expect(await fetchOk(port)).toBe('ok');

        const restarted = await server.call('POST', path, { action: 'restart' });
        expect(restarted.status).toBe(200);
        expect(restarted.body.data).toMatchObject({ running: true, status: 'running', port });
        expect(restarted.body.data.pid).not.toBe(secondPid);
        expect(await fetchOk(port)).toBe('ok');

        const finalStop = await server.call('POST', path, { action: 'stop' });
        expect(finalStop.status).toBe(200);
        expect(finalStop.body.data).toMatchObject({ running: false, status: 'stopped' });
    }, 60_000);

    test('viewers read status, members start/stop, non-members get 404; actions are attributed', async () => {
        const port = await freePort();
        addRepo('app', port);
        const path = '/api/projects/app/preview';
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
        const as = (cookie: string) => (method: string, url: string, json?: unknown) =>
            server.call(method, url, json, { headers: { cookie } });
        const asViewer = as(viewer.cookie);
        const asMember = as(member.cookie);
        const asOutsider = as(outsider.cookie);

        expect((await asViewer('GET', path)).status).toBe(200);
        expect((await asViewer('POST', path, { action: 'start' })).status).toBe(403);
        expect((await asOutsider('GET', path)).status).toBe(404);
        expect((await asOutsider('POST', path, { action: 'start' })).status).toBe(404);

        const started = await asMember('POST', path, { action: 'start' });
        expect(started.status).toBe(200);
        expect(started.body.data.running).toBe(true);
        try {
            expect(await fetchOk(port)).toBe('ok');
            expect((await asMember('POST', path, { action: 'invalid' })).status).toBe(400);
        } finally {
            const stopped = await asMember('POST', path, { action: 'stop' });
            expect(stopped.status).toBe(200);
            expect(stopped.body.data.running).toBe(false);
        }

        const log = server.repo.activity.list({ project: 'app' });
        expect(log.some((a) => a.actor === member.id && a.kind === 'preview.started')).toBe(true);
        expect(log.some((a) => a.actor === member.id && a.kind === 'preview.stopped')).toBe(true);
    }, 60_000);

    test('missing preview config reports configured false and refuses start with 400', async () => {
        addRepo('plain');
        const path = '/api/projects/plain/preview';
        const status = await server.call('GET', path);
        expect(status.status).toBe(200);
        expect(status.body.data).toMatchObject({ configured: false, running: false, port: 0 });

        const started = await server.call('POST', path, { action: 'start' });
        expect(started.status).toBe(400);
        expect(started.body.message).toContain('no preview command configured');
    });
});
