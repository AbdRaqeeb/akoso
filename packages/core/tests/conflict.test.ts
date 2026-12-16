import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initProject, loadProject, type ResolvedProject } from '@akoso/config';
import { type Database, openDb } from '@akoso/db';
import { addWorktree, branchFor, git, isClean } from '@akoso/git';
import { isAppError, nowIso, runSync } from '@akoso/shared';
import {
    mergeTask,
    newConflictService,
    newEventBus,
    newIssueServiceFromDb,
    newRegistry,
    newRunRepository,
    type PipelineContext,
    readEvents,
} from '../src';

const TASK = 'M1.1';

let root: string;
let saved: NodeJS.ProcessEnv;
let db: Database;
let repo: string;
let project: ResolvedProject;
let ctx: PipelineContext;
let runsRoot: string;
let worktree: string;

const sh = (cwd: string, ...args: string[]) => {
    const r = runSync(['git', '-C', cwd, ...args]);
    if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
};
const write = (dir: string, rel: string, content: string | Buffer) => {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), content);
};
const commit = (dir: string, msg: string) => {
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', msg);
};

/** A branch and base with one conflict of every kind, plus a blocked issue and a failed run record. */
function setupConflict() {
    write(repo, 'a.txt', 'init a\n');
    write(repo, 'b.txt', 'init b\n');
    write(repo, 'c.txt', 'init c\n');
    write(repo, 'd.txt', 'init d\n');
    write(repo, 'e.txt', 'init e\n');
    write(repo, 'f.txt', 'init f\n');
    write(repo, 'g.bin', Buffer.from('bin\0init', 'utf8'));
    write(repo, 'big.txt', 'init big\n');
    commit(repo, 'init files');

    worktree = join(root, 'wt', TASK);
    addWorktree(repo, worktree, branchFor(TASK), 'main');
    sh(worktree, 'config', 'user.email', 't@example.com');
    sh(worktree, 'config', 'user.name', 't');

    // The task changes every file.
    write(worktree, 'a.txt', 'task a\n');
    write(worktree, 'b.txt', 'task b\n');
    write(worktree, 'c.txt', 'task c\n');
    write(worktree, 'd.txt', 'task d\n');
    rmSync(join(worktree, 'e.txt'));
    write(worktree, 'f.txt', 'task f\n');
    write(worktree, 'g.bin', Buffer.from('bin\0task', 'utf8'));
    write(worktree, 'big.txt', `task\n${'x'.repeat(450_000)}`);
    commit(worktree, 'task changes');

    // The base changes the same files differently (including deletes on each side).
    write(repo, 'a.txt', 'base a\n');
    write(repo, 'b.txt', 'base b\n');
    write(repo, 'c.txt', 'base c\n');
    write(repo, 'd.txt', 'base d\n');
    write(repo, 'e.txt', 'base e\n');
    rmSync(join(repo, 'f.txt'));
    write(repo, 'g.bin', Buffer.from('bin\0base', 'utf8'));
    write(repo, 'big.txt', `base\n${'y'.repeat(450_000)}`);
    commit(repo, 'base changes');

    const issues = newIssueServiceFromDb({ DB: db });
    const issue = issues.create({ project: 'app', key: TASK, title: 'Login form', status: 'todo' });
    issues.update('app', TASK, {
        status: 'blocked',
        blockedReason: 'merge conflict',
        blockedAt: nowIso(),
    });
    const artifactDir = join(runsRoot, TASK, '1');
    newRunRepository({ DB: db }).create({
        project: 'app',
        task: TASK,
        issueId: issue.id,
        state: 'needs-human',
        step: 'merge conflict',
        branch: branchFor(TASK),
        worktree,
        artifactDir,
        data: {
            verdict: 'PASS',
            base_branch: 'main',
            error: 'squash merge failed:\nCONFLICT (content)',
            merge_failures: 1,
            round: 1,
        },
    });
    return { artifactDir };
}

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-conflict-'));
    saved = { ...process.env };
    process.env.XDG_CONFIG_HOME = join(root, 'config');
    process.env.XDG_DATA_HOME = join(root, 'data');
    process.env.LOCALAPPDATA = join(root, 'local');
    db = openDb(join(root, 'a.db'));

    repo = join(root, 'app');
    mkdirSync(repo, { recursive: true });
    sh(root, 'init', '-q', '-b', 'main', repo);
    sh(repo, 'config', 'user.email', 't@example.com');
    sh(repo, 'config', 'user.name', 't');
    write(repo, 'README.md', '# app\n');
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-q', '-m', 'init');
    initProject(db, repo, 'app');
    commit(repo, 'akoso config');

    project = loadProject(repo);
    project.commands.checks = ['true'];
    project.commands.setup = [];
    runsRoot = join(root, 'runs', 'app');
    ctx = { db, registry: newRegistry(), project, bus: newEventBus(), runsRoot };
});

afterEach(() => {
    db.close(true);
    process.env = saved;
    rmSync(root, { recursive: true, force: true });
});

describe('conflict resolver workflow', () => {
    test('resolve one file each way, finish, then mergeTask is clean', async () => {
        const { artifactDir } = setupConflict();
        const service = newConflictService({ db, project, runsRoot, bus: ctx.bus });

        const before = service.status(TASK);
        expect(before.merging).toBe(false);
        expect(before.predicted).toEqual(
            expect.arrayContaining(['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt', 'f.txt', 'g.bin', 'big.txt'])
        );

        // A live run pid is refused while the run is active.
        const runs = newRunRepository({ DB: db });
        const run = runs.list({ project: 'app', task: TASK, limit: 1 })[0];
        if (!run) throw new Error('missing run');
        runs.update(run.id, { state: 'building', data: { pid: process.pid } });
        try {
            service.status(TASK);
            throw new Error('expected active run to be refused');
        } catch (error) {
            expect(isAppError(error, 'conflict/conflict')).toBe(true);
        }
        runs.update(run.id, { state: 'needs-human', step: 'merge conflict', data: { pid: null } });

        const started = service.start(TASK);
        expect(started.merging).toBe(true);
        expect(started.files.map((f) => f.path).sort()).toEqual(
            ['a.txt', 'b.txt', 'big.txt', 'c.txt', 'd.txt', 'e.txt', 'f.txt', 'g.bin'].sort()
        );
        expect(JSON.parse(readFileSync(join(artifactDir, 'conflicts.json'), 'utf8')).files).toHaveLength(8);
        expect(readEvents(artifactDir).some((e) => e.actor === 'dashboard' && e.text.includes('conflicted'))).toBe(
            true
        );

        const a = service.file(TASK, 'a.txt');
        expect(a.ours).toContain('task a');
        expect(a.theirs).toContain('base a');
        expect(a.ancestor).toContain('init a');
        expect(a.working).toContain('<<<<<<<');
        expect(a.markers).toBeGreaterThan(0);
        expect(a.binary).toBe(false);
        expect(a.too_big).toBe(false);

        const binary = service.file(TASK, 'g.bin');
        expect(binary.binary).toBe(true);
        expect(binary.working).toBeNull();
        expect(binary.ours).toContain('task');

        const big = service.file(TASK, 'big.txt');
        expect(big.too_big).toBe(true);

        expect(() =>
            service.resolve(TASK, 'a.txt', 'content', '<<<<<<< HEAD\ntask\n=======\nbase\n>>>>>>> main\n')
        ).toThrow(/conflict markers/);
        expect(() => service.file(TASK, '../escape.txt')).toThrow(/not a conflicted file/);

        service.resolve(TASK, 'a.txt', 'ours');
        service.resolve(TASK, 'b.txt', 'theirs');
        service.resolve(TASK, 'c.txt', 'content', 'resolved c\n');
        service.resolve(TASK, 'd.txt', 'delete');
        // e: the task deleted it, keeping ours means deleting.
        service.resolve(TASK, 'e.txt', 'ours');
        // f: the base deleted it, keeping theirs means deleting.
        service.resolve(TASK, 'f.txt', 'theirs');
        service.resolve(TASK, 'g.bin', 'ours');
        const afterBig = service.resolve(TASK, 'big.txt', 'theirs');
        expect(afterBig.files).toEqual([]);
        expect(afterBig.resolved.sort()).toEqual(
            ['a.txt', 'b.txt', 'big.txt', 'c.txt', 'd.txt', 'e.txt', 'f.txt', 'g.bin'].sort()
        );

        expect(existsSync(join(worktree, 'd.txt'))).toBe(false);

        const finished = service.finish(TASK);
        expect(finished.finished).toBe(true);
        expect(finished.merging).toBe(false);
        expect(finished.clean).toBeUndefined();
        expect(finished.commit).toBeTruthy();

        const updatedRun = runs.list({ project: 'app', task: TASK, limit: 1 })[0];
        expect(updatedRun).toMatchObject({
            state: 'needs-human',
            step: 'merge conflict resolved',
            data: { error: null, issues: null, merge_failures: 0 },
        });
        const issue = newIssueServiceFromDb({ DB: db }).require('app', TASK);
        expect(issue).toMatchObject({ status: 'todo', blockedReason: null, blockedAt: null });
        expect(readEvents(artifactDir).some((e) => e.text.includes('conflicts resolved'))).toBe(true);

        // The branch now contains main, so mergeTask retries the merge cleanly.
        const merged = await mergeTask(ctx, TASK);
        expect(merged.state).toBe('merged');
        expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toContain('task a');
        expect(readFileSync(join(repo, 'b.txt'), 'utf8')).toContain('base b');
        expect(readFileSync(join(repo, 'c.txt'), 'utf8')).toContain('resolved c');
        expect(existsSync(join(repo, 'd.txt'))).toBe(false);
        expect(existsSync(join(repo, 'e.txt'))).toBe(false);
        expect(existsSync(join(repo, 'f.txt'))).toBe(false);
        expect(readFileSync(join(repo, 'g.bin'), 'utf8')).toContain('task');
        expect(readFileSync(join(repo, 'big.txt'), 'utf8').replace(/\r\n/g, '\n').startsWith('base\n')).toBe(true);
        expect(isClean(repo).clean).toBe(true);
    });

    test('finish refuses staged conflict markers', () => {
        setupConflict();
        const service = newConflictService({ db, project, runsRoot });
        service.start(TASK);
        // Stage an extra marker-bearing file: finish must refuse while markers remain staged.
        write(worktree, 'marker.txt', '<<<<<<< HEAD\nx\n');
        git(worktree, 'add', 'marker.txt');
        for (const path of service.status(TASK).files.map((f) => f.path)) {
            service.resolve(TASK, path, path === 'g.bin' || path === 'big.txt' ? 'ours' : 'delete');
        }
        try {
            service.finish(TASK);
            throw new Error('expected finish to refuse markers');
        } catch (error) {
            expect(isAppError(error, 'conflict/conflict')).toBe(true);
        }
    });

    test('abort restores the branch and leaves the worktree clean', () => {
        setupConflict();
        const service = newConflictService({ db, project, runsRoot });
        const started = service.start(TASK);
        expect(started.merging).toBe(true);
        const aborted = service.abort(TASK);
        expect(aborted.merging).toBe(false);
        expect(sh(worktree, 'status', '--porcelain')).toBe('');
        expect(readFileSync(join(worktree, 'a.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe('task a\n');
        expect(service.status(TASK).predicted).toContain('a.txt');
    });

    test('a clean base merge commits straight away and marks the run resolved', () => {
        worktree = join(root, 'wt', 'clean');
        addWorktree(repo, worktree, 'akoso/clean', 'main');
        sh(worktree, 'config', 'user.email', 't@example.com');
        sh(worktree, 'config', 'user.name', 't');
        write(worktree, 'task-only.txt', 'task\n');
        commit(worktree, 'task change');
        // main changed a different file: no conflict.
        write(repo, 'base-only.txt', 'base\n');
        commit(repo, 'base change');
        const issues = newIssueServiceFromDb({ DB: db });
        const issue = issues.create({ project: 'app', key: 'M2.1', title: 'Clean merge' });
        newRunRepository({ DB: db }).create({
            project: 'app',
            task: 'M2.1',
            issueId: issue.id,
            state: 'needs-human',
            step: 'merge conflict',
            branch: 'akoso/clean',
            worktree,
            data: { verdict: 'PASS', base_branch: 'main', merge_failures: 1 },
        });
        const service = newConflictService({ db, project, runsRoot });
        const result = service.start('M2.1');
        expect(result.clean).toBe(true);
        expect(result.finished).toBe(true);
        expect(result.merging).toBe(false);
        expect(existsSync(join(worktree, 'base-only.txt'))).toBe(true);
        expect(newRunRepository({ DB: db }).list({ project: 'app', task: 'M2.1', limit: 1 })[0]).toMatchObject({
            state: 'needs-human',
            step: 'merge conflict resolved',
        });
    });
});
