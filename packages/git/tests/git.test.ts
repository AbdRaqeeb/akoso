import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isAppError, isWindows, pidAlive, runSync, stream } from '@akoso/shared';
import {
    abortMerge,
    addWorktree,
    branchExists,
    branchFor,
    changedFiles,
    commitAll,
    commitCount,
    conflictFile,
    detail,
    diffStat,
    finishResolve,
    inventory,
    isClean,
    isMerging,
    listWorktrees,
    predictConflicts,
    pushFastForward,
    remoteLink,
    removeWorktree,
    resolveFile,
    rev,
    squashMerge,
    startResolve,
    trialMerge,
    worktreeExists,
} from '../src';

let root: string;
let repo: string;

const sh = (cwd: string, ...args: string[]) => {
    const r = runSync(['git', '-C', cwd, ...args]);
    if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
};
const write = (dir: string, rel: string, text: string) => {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), text);
};
const commit = (dir: string, rel: string, text: string, msg = `edit ${rel}`) => {
    write(dir, rel, text);
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', msg);
};

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-git-'));
    repo = join(root, 'repo');
    runSync(['git', 'init', '-q', '-b', 'main', repo]);
    sh(repo, 'config', 'user.email', 't@example.com');
    sh(repo, 'config', 'user.name', 't');
    commit(repo, 'app.txt', 'line 1\nline 2\nline 3\n', 'init');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A task worktree with one commit changing app.txt line 2. */
function taskWorktree(task = 'M1.1', line2 = 'task change') {
    const wt = join(root, 'wt', task);
    addWorktree(repo, wt, branchFor(task), 'main');
    sh(wt, 'config', 'user.email', 't@example.com');
    sh(wt, 'config', 'user.name', 't');
    commit(wt, 'app.txt', `line 1\n${line2}\nline 3\n`, `feat: ${task}`);
    return wt;
}

describe('worktrees', () => {
    test('branch prefix differs from aroom', () => {
        expect(branchFor('M1.9 thing')).toBe('akoso/M1.9-thing');
    });

    test('add, list, stats, remove', () => {
        const wt = taskWorktree();
        expect(worktreeExists(repo, wt)).toBe(true);
        expect(listWorktrees(repo).find((w) => w.branch === 'akoso/M1.1')).toBeTruthy();
        expect(commitCount(wt, 'main')).toBe(1);
        expect(changedFiles(wt, 'main')).toEqual(['app.txt']);
        expect(diffStat(wt, 'main')).toEqual({ files: 1, insertions: 1, deletions: 1 });
        removeWorktree(repo, wt, 'akoso/M1.1');
        expect(existsSync(wt)).toBe(false);
        expect(branchExists(repo, 'akoso/M1.1')).toBe(false);
    });

    test('refuses a leftover branch or path', () => {
        const wt = taskWorktree();
        expect(() => addWorktree(repo, wt, 'akoso/other', 'main')).toThrow('worktree already exists');
        expect(() => addWorktree(repo, join(root, 'wt', 'new'), 'akoso/M1.1', 'main')).toThrow('already exists');
        mkdirSync(join(root, 'plain'));
        expect(() => addWorktree(repo, join(root, 'plain'), 'akoso/p', 'main')).toThrow('not a worktree');
    });

    test.skipIf(isWindows)(
        'remove stops processes still running inside the worktree',
        async () => {
            const wt = taskWorktree();
            const server = stream(['sleep', '60'], { cwd: wt });
            await Bun.sleep(200);
            removeWorktree(repo, wt);
            await server.exited;
            expect(pidAlive(server.pid)).toBe(false);
        },
        30_000
    );
});

describe('squash merge', () => {
    test('merges and commits on the base', () => {
        taskWorktree();
        const sha = squashMerge(repo, 'akoso/M1.1', 'main', 'feat: m1.1 (M1.1)');
        expect(rev(repo)).toBe(sha);
        expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toContain('task change');
        expect(sh(repo, 'log', '-1', '--format=%s')).toBe('feat: m1.1 (M1.1)');
    });

    test('a conflict resets the base and keeps the branch', () => {
        taskWorktree();
        commit(repo, 'app.txt', 'line 1\nbase change\nline 3\n');
        const before = rev(repo);
        expect(predictConflicts(repo, 'main', 'akoso/M1.1')).toEqual(['app.txt']);
        try {
            squashMerge(repo, 'akoso/M1.1', 'main', 'x');
            throw new Error('expected squashMerge to fail');
        } catch (error) {
            expect(isAppError(error, 'git/failed')).toBe(true);
        }
        expect(rev(repo)).toBe(before);
        expect(isClean(repo, true).clean).toBe(true);
        expect(branchExists(repo, 'akoso/M1.1')).toBe(true);
    });

    test('refuses a dirty base and reports an empty branch', () => {
        const wt = join(root, 'wt', 'empty');
        addWorktree(repo, wt, 'akoso/empty', 'main');
        expect(() => squashMerge(repo, 'akoso/empty', 'main', 'x')).toThrow('no changes');
        expect(isClean(repo).clean).toBe(true);
        write(repo, 'app.txt', 'dirty\n');
        expect(() => squashMerge(repo, 'akoso/empty', 'main', 'x')).toThrow('not clean');
    });

    test('a timestamp-only change does not make the base dirty', () => {
        writeFileSync(join(repo, 'app.txt'), readFileSync(join(repo, 'app.txt')));
        expect(isClean(repo).clean).toBe(true);
    });
});

describe('integration gate trial merge', () => {
    test('up to date, merged, conflict', () => {
        const wt = taskWorktree();
        expect(trialMerge(wt, 'main')).toBe('up_to_date');
        commit(repo, 'other.txt', 'base only\n');
        expect(trialMerge(wt, 'main')).toBe('merged');
        expect(existsSync(join(wt, 'other.txt'))).toBe(true);
        abortMerge(wt);
        expect(existsSync(join(wt, 'other.txt'))).toBe(false);
        commit(repo, 'app.txt', 'line 1\nbase change\nline 3\n');
        expect(trialMerge(wt, 'main')).toBe('conflict');
        expect(isMerging(wt)).toBe(false);
        expect(isClean(wt, true).clean).toBe(true);
    });
});

describe('conflict resolution in the worktree', () => {
    test('start, inspect, resolve, finish; then the squash merge is clean', () => {
        const wt = taskWorktree();
        commit(repo, 'app.txt', 'line 1\nbase change\nline 3\n');
        write(wt, 'notes.txt', 'uncommitted agent work\n');
        const started = startResolve(wt, 'main', 'wip: before resolving', 'merge main');
        expect(started).toEqual({ files: ['app.txt'], committedWip: true });
        const file = conflictFile(wt, 'app.txt');
        expect(file.ours).toContain('task change');
        expect(file.theirs).toContain('base change');
        expect(file.markers).toBe(1);
        expect(() => resolveFile(wt, 'app.txt', { content: '<<<<<<< HEAD\nx\n' })).toThrow('markers');
        expect(() => resolveFile(wt, '../escape.txt', { keep: 'ours' })).toThrow('not a conflicted file');
        resolveFile(wt, 'app.txt', { content: 'line 1\nboth changes\nline 3\n' });
        finishResolve(wt, 'merge main into akoso/M1.1', ['app.txt']);
        expect(isMerging(wt)).toBe(false);
        squashMerge(repo, 'akoso/M1.1', 'main', 'feat: m1.1');
        expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toContain('both changes');
        expect(readFileSync(join(repo, 'notes.txt'), 'utf8')).toContain('uncommitted agent work');
    });

    test('keep theirs; finish refuses while files are unresolved', () => {
        const wt = taskWorktree();
        commit(repo, 'app.txt', 'line 1\nbase change\nline 3\n');
        startResolve(wt, 'main', 'wip', 'merge');
        expect(() => finishResolve(wt, 'm', ['app.txt'])).toThrow('still conflicted');
        resolveFile(wt, 'app.txt', { keep: 'theirs' });
        finishResolve(wt, 'm', ['app.txt']);
        expect(readFileSync(join(wt, 'app.txt'), 'utf8')).toContain('base change');
    });

    test('a clean base merge is committed straight away', () => {
        const wt = taskWorktree();
        commit(repo, 'other.txt', 'base only\n');
        expect(startResolve(wt, 'main', 'wip', 'merge main').files).toEqual([]);
        expect(isMerging(wt)).toBe(false);
        expect(sh(wt, 'log', '-1', '--format=%s')).toBe('merge main');
    });
});

describe('push', () => {
    let remote: string;
    beforeEach(() => {
        remote = join(root, 'remote.git');
        runSync(['git', 'init', '-q', '--bare', remote]);
        sh(repo, 'remote', 'add', 'origin', remote);
    });

    test('first push, then up to date, then fast-forward', async () => {
        const first = await pushFastForward(repo, { branch: 'main' });
        expect(first).toMatchObject({ ok: true, pushed: true });
        expect(sh(repo, 'rev-parse', '--abbrev-ref', 'main@{u}')).toBe('origin/main');
        expect(await pushFastForward(repo, { branch: 'main' })).toMatchObject({ ok: true, pushed: false });
        commit(repo, 'b.txt', 'b\n');
        expect(await pushFastForward(repo, { branch: 'main' })).toMatchObject({ ok: true, pushed: true });
        expect(sh(remote, 'rev-parse', 'main')).toBe(rev(repo));
    });

    test('never forces over remote commits', async () => {
        await pushFastForward(repo, { branch: 'main' });
        const other = join(root, 'other');
        runSync(['git', 'clone', '-q', '-b', 'main', remote, other]);
        sh(other, 'config', 'user.email', 'o@example.com');
        sh(other, 'config', 'user.name', 'o');
        commit(other, 'theirs.txt', 'x\n');
        sh(other, 'push', '-q', 'origin', 'main');
        commit(repo, 'ours.txt', 'y\n');
        const result = await pushFastForward(repo, { branch: 'main' });
        expect(result.ok).toBe(false);
        expect(result.error).toContain('pull or rebase');
        expect(sh(remote, 'rev-parse', 'main')).not.toBe(rev(repo));
    });

    test('reports a missing remote and the wrong branch', async () => {
        expect((await pushFastForward(repo, { branch: 'main', remote: 'nope' })).error).toContain('not configured');
        sh(repo, 'checkout', '-q', '-b', 'side');
        expect((await pushFastForward(repo, { branch: 'main' })).error).toContain('not main');
    });
});

describe('inventory', () => {
    test('remote links', () => {
        expect(remoteLink('git@github.com:AbdRaqeeb/akoso.git')).toBe('https://github.com/AbdRaqeeb/akoso');
        expect(remoteLink('ssh://git@gitlab.com:2222/group/proj.git')).toBe('https://gitlab.com/group/proj');
        expect(remoteLink('https://user:token@github.com/a/b.git')).toBe('https://github.com/a/b');
        expect(remoteLink('/local/path')).toBe('');
    });

    test('branches, worktrees, remotes and detail', () => {
        taskWorktree();
        sh(repo, 'remote', 'add', 'origin', 'git@github.com:me/repo.git');
        const inv = inventory(repo);
        expect(inv.branches[0]).toMatchObject({ name: 'main', current: true });
        expect(inv.branches.map((b) => b.name)).toContain('akoso/M1.1');
        expect(inv.worktrees).toHaveLength(2);
        expect(inv.remotes).toEqual([
            { name: 'origin', url: 'git@github.com:me/repo.git', link: 'https://github.com/me/repo' },
        ]);
        const d = detail(repo);
        expect(d).toMatchObject({
            branch: 'main',
            clean: true,
            remoteName: 'origin',
            worktrees: 2,
            branchCount: 2,
            ahead: null,
        });
        expect(commitAll(repo, 'nothing')).toBe(false);
    });
});
