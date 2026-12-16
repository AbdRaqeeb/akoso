import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { registerProject } from '@akoso/config';
import { newRegistry } from '@akoso/core';
import { addWorktree, branchFor, isClean } from '@akoso/git';
import { nowIso, runSync } from '@akoso/shared';
import mockRunner from '../../../../adapters/runners/mock/src/index';
import { newTestServer } from '../utils/server';

let server: Awaited<ReturnType<typeof newTestServer>>;
let registry: ReturnType<typeof newRegistry>;

function sh(cwd: string, ...args: string[]) {
    const result = runSync(['git', '-C', cwd, ...args]);
    if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
}

function write(dir: string, rel: string, text: string) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
}

function addRepo(name: string): string {
    const repo = join(server.dir, 'repos', name);
    mkdirSync(join(repo, '.akoso'), { recursive: true });
    sh(server.dir, 'init', '-q', '-b', 'main', repo);
    sh(repo, 'config', 'user.email', 'test@example.com');
    sh(repo, 'config', 'user.name', 'Test');
    write(repo, 'README.md', '# app\n');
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
        commands: {
            setup: [],
            checks: ['test -f README.md'],
            pre_merge: [],
            check_timeout_min: 1,
        },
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

interface ConflictSetup {
    repo: string;
    worktree: string;
    task: string;
    path: string;
    files: string[];
}

function setupConflict(name = 'app', task = 'M1.1'): ConflictSetup {
    const repo = addRepo(name);
    const files = ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'nested/file.txt'];
    for (const file of files) write(repo, file, `init ${file}\n`);
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-q', '-m', 'files');

    const worktree = join(server.dir, 'worktrees', name, 'task');
    addWorktree(repo, worktree, branchFor(task), 'main');
    sh(worktree, 'config', 'user.email', 'test@example.com');
    sh(worktree, 'config', 'user.name', 'Test');
    for (const file of files) write(worktree, file, `task ${file}\n`);
    sh(worktree, 'add', '-A');
    sh(worktree, 'commit', '-q', '-m', 'task changes');
    const baseSha = sh(repo, 'rev-parse', 'HEAD');

    for (const file of files) write(repo, file, `base ${file}\n`);
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-q', '-m', 'base changes');

    const issue = server.repo.issue.create({
        project: name,
        key: task,
        title: 'Login form',
        status: 'blocked',
    });
    server.repo.issue.update(name, task, {
        blockedReason: 'merge conflict',
        blockedAt: nowIso(),
    });
    const artifactDir = join(server.dir, 'runs', name, task, '1');
    mkdirSync(artifactDir, { recursive: true });
    server.repo.run.create({
        project: name,
        task,
        issueId: issue.id,
        state: 'needs-human',
        step: 'merge conflict',
        branch: branchFor(task),
        worktree,
        artifactDir,
        data: {
            verdict: 'PASS',
            base_branch: 'main',
            base_sha: baseSha,
            title: 'Login form',
            error: 'squash merge failed:\nCONFLICT (content)',
            merge_failures: 1,
            round: 1,
        },
    });
    return {
        repo,
        worktree,
        task,
        path: `/api/projects/${name}/issues/${task}/conflicts`,
        files,
    };
}

function latestRun() {
    return server.repo.run.list({ project: 'app', task: 'M1.1', limit: 1 })[0];
}

async function waitFor(predicate: () => boolean, tries = 400): Promise<void> {
    for (let i = 0; i < tries; i++) {
        if (predicate()) return;
        await Bun.sleep(25);
    }
}

beforeEach(async () => {
    registry = newRegistry();
    registry.registerRunner(mockRunner);
    server = await newTestServer({ registry });
});

afterEach(() => {
    server.close();
    rmSync(server.dir, { recursive: true, force: true });
});

describe('conflicts API', () => {
    test('access: viewers read only, members resolve, non-members get 404; mutations are attributed', async () => {
        const { path } = setupConflict();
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
        expect((await asViewer('POST', `${path}/start`)).status).toBe(403);
        expect((await asViewer('PUT', `${path}/files/a.txt`, { resolution: 'ours' })).status).toBe(403);

        expect((await asOutsider('GET', path)).status).toBe(404);
        expect((await asOutsider('POST', `${path}/start`)).status).toBe(404);
        expect((await asOutsider('GET', `${path}/files/a.txt`)).status).toBe(404);
        expect((await asOutsider('PUT', `${path}/files/a.txt`, { resolution: 'ours' })).status).toBe(404);

        const started = await asMember('POST', `${path}/start`);
        expect(started.status).toBe(200);
        expect(started.body.data.merging).toBe(true);
        expect((await asViewer('GET', `${path}/files/a.txt`)).status).toBe(200);
        expect((await asMember('PUT', `${path}/files/a.txt`, { resolution: 'ours' })).status).toBe(200);

        const activity = server.repo.activity.list({ project: 'app' });
        expect(activity.some((a) => a.actor === member.id && a.kind === 'conflict.started')).toBe(true);
        expect(activity.some((a) => a.actor === member.id && a.kind === 'conflict.resolved')).toBe(true);
    });

    test('status, start, file, resolve each way, finish and merge end to end', async () => {
        const { repo, task, path, files } = setupConflict();

        const before = await server.call('GET', path);
        expect(before.status).toBe(200);
        expect(before.body.data.merging).toBe(false);
        expect(before.body.data.predicted).toEqual(expect.arrayContaining(files));

        const started = await server.call('POST', `${path}/start`);
        expect(started.status).toBe(200);
        expect(started.body.data.merging).toBe(true);
        expect(started.body.data.files.map((f: { path: string }) => f.path).sort()).toEqual([...files].sort());
        expect(started.body.data.files.every((f: { markers: number }) => f.markers > 0)).toBe(true);

        const file = await server.call('GET', `${path}/files/${encodeURIComponent('nested/file.txt')}`);
        expect(file.status).toBe(200);
        expect(file.body.data).toMatchObject({
            path: 'nested/file.txt',
            binary: false,
            too_big: false,
        });
        expect(file.body.data.ours).toContain('task nested/file.txt');
        expect(file.body.data.theirs).toContain('base nested/file.txt');
        expect(file.body.data.ancestor).toContain('init nested/file.txt');
        expect(file.body.data.working).toContain('<<<<<<<');

        const markers = await server.call('PUT', `${path}/files/a.txt`, {
            resolution: 'content',
            content: '<<<<<<< HEAD\ntask\n=======\nbase\n>>>>>>> main\n',
        });
        expect(markers.status).toBe(400);
        expect(markers.body.message).toContain('conflict markers');

        const resolves: [string, string, string?][] = [
            ['a.txt', 'ours'],
            ['b.txt', 'theirs'],
            ['c.txt', 'content', 'resolved c\n'],
            ['d.txt', 'delete'],
            ['nested/file.txt', 'content', 'resolved nested\n'],
        ];
        let after = started;
        for (const [filePath, resolution, content] of resolves) {
            after = await server.call('PUT', `${path}/files/${filePath}`, {
                resolution,
                ...(content === undefined ? {} : { content }),
            });
            expect(after.status).toBe(200);
        }
        expect(after.body.data.files).toEqual([]);
        expect(after.body.data.resolved.sort()).toEqual([...files].sort());

        const finished = await server.call('POST', `${path}/finish`, {
            message: 'merge main into branch',
            next: 'merge',
        });
        expect(finished.status).toBe(200);
        expect(finished.body.data).toMatchObject({ finished: true, merging: false, next: 'merge' });
        expect(finished.body.data.commit).toBeTruthy();

        await waitFor(() => latestRun()?.state === 'merged');
        expect(latestRun()?.state).toBe('merged');
        expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toContain('task a.txt');
        expect(readFileSync(join(repo, 'b.txt'), 'utf8')).toContain('base b.txt');
        expect(readFileSync(join(repo, 'c.txt'), 'utf8')).toContain('resolved c');
        expect(existsSync(join(repo, 'd.txt'))).toBe(false);
        expect(readFileSync(join(repo, 'nested', 'file.txt'), 'utf8')).toContain('resolved nested');
        expect(isClean(repo).clean).toBe(true);
        expect(server.repo.issue.require('app', task).status).toBe('done');

        const completed = server.repo.activity.list({ project: 'app' });
        expect(completed.some((a) => a.kind === 'conflict.finished' && a.task === task)).toBe(true);
    });

    test('abort restores the branch; finish without next updates the run and unblocks the issue', async () => {
        const { worktree, task, path, files } = setupConflict();

        const started = await server.call('POST', `${path}/start`);
        expect(started.body.data.merging).toBe(true);
        const aborted = await server.call('POST', `${path}/abort`);
        expect(aborted.status).toBe(200);
        expect(aborted.body.data.merging).toBe(false);
        expect(sh(worktree, 'status', '--porcelain')).toBe('');
        expect(readFileSync(join(worktree, 'a.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe('task a.txt\n');

        const restarted = await server.call('POST', path, { action: 'start' });
        expect(restarted.status).toBe(200);
        expect(restarted.body.data.merging).toBe(true);
        for (const file of files) {
            const res = await server.call('PUT', `${path}/files/${file}`, { resolution: 'ours' });
            expect(res.status).toBe(200);
        }
        const finished = await server.call('POST', `${path}/finish`);
        expect(finished.status).toBe(200);
        expect(finished.body.data).toMatchObject({ finished: true, merging: false });
        expect(latestRun()).toMatchObject({
            state: 'needs-human',
            step: 'merge conflict resolved',
            data: { error: null, issues: null, merge_failures: 0 },
        });
        expect(server.repo.issue.require('app', task)).toMatchObject({
            status: 'todo',
            blockedReason: null,
            blockedAt: null,
        });
        expect(server.repo.activity.list({ project: 'app' }).some((a) => a.kind === 'conflict.aborted')).toBe(true);
    });

    test('finish and re-verify runs verifyTask on the resolved branch', async () => {
        const { task, path, files } = setupConflict();
        expect((await server.call('POST', `${path}/start`)).status).toBe(200);
        for (const file of files) {
            expect((await server.call('PUT', `${path}/files/${file}`, { resolution: 'ours' })).status).toBe(200);
        }
        const finished = await server.call('POST', `${path}/finish`, { next: 'verify' });
        expect(finished.status).toBe(200);
        expect(finished.body.data.next).toBe('verify');
        await waitFor(() => latestRun()?.state === 'passed');
        expect(latestRun()?.state).toBe('passed');
        expect(server.repo.issue.require('app', task).status).toBe('in_review');
    });
});
