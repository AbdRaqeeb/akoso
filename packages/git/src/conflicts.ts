/**
 * Resolving a task branch's conflicts with the base, inside the task's own
 * worktree (never the main checkout):
 *
 *   startResolve    merge the base into the branch, leaving conflicts staged
 *   conflictFile    ancestor (base), ours (task), theirs (base) and working copy
 *   resolveConflict keep ours / keep theirs / save content / delete, then stage
 *   finishResolve   refuse while unmerged paths or markers remain, then commit
 *   abortResolve    give up (from merge.ts)
 *
 * Afterwards the branch already contains the base, so its squash merge is clean.
 */

import { closeSync, existsSync, mkdirSync, openSync, readSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { appError, isAppError, samePath } from '@akoso/shared';
import { git, gitError, gitOk } from './exec';
import { abortMerge, isMerging } from './merge';
import { worktreeExists } from './worktree';

export const MAX_CONFLICT_FILE = 400_000;
const MARKER = /^(<{7}|={7}|>{7})( |$)/m;
const START_MARKER = /^<{7}( |$)/gm;

export const hasConflictMarkers = (text: string): boolean => MARKER.test(text);
export const countConflictMarkers = (text: string): number => (text.match(START_MARKER) ?? []).length;

export const unmergedFiles = (worktree: string): string[] =>
    git(worktree, 'diff', '--name-only', '--diff-filter=U')
        .stdout.split('\n')
        .filter((l) => l.trim());

/** Refuse to run conflict resolution in the main checkout or outside a real worktree of `repo`. */
export function assertTaskWorktree(repo: string, worktree: string): void {
    if (!worktree) {
        throw appError('conflict/not-found', 'the task has no worktree, so there is nothing to resolve');
    }
    if (samePath(repo, worktree)) {
        throw appError(
            'conflict/invalid',
            'refusing to touch the main checkout; resolve conflicts in the task worktree'
        );
    }
    if (!existsSync(worktree) || !worktreeExists(repo, worktree)) {
        throw appError('conflict/not-found', `${worktree} is not a worktree of ${repo}`);
    }
}

/** Resolve `rel` to an absolute path inside the worktree; refuses traversal, absolute paths and symlink escapes. */
function safePath(worktree: string, rel: string, allowed: string[]): string {
    if (!allowed.includes(rel)) throw appError('conflict/invalid', `${rel} is not a conflicted file`);
    if (!rel || isAbsolute(rel)) throw appError('conflict/invalid', 'path escapes the worktree');
    const root = realpathSync(worktree);
    const full = resolve(root, rel);
    if (full === root || !full.startsWith(root + sep)) {
        throw appError('conflict/invalid', 'path escapes the worktree');
    }
    try {
        const real = existsSync(full) ? realpathSync(full) : realpathSync(dirname(full));
        if (real !== root && !real.startsWith(root + sep)) {
            throw appError('conflict/invalid', 'path escapes the worktree');
        }
    } catch (error) {
        if (isAppError(error)) throw error;
        // Parent directory is gone; the lexical check above already keeps us inside the worktree.
    }
    return full;
}

/** Read at most `maxBytes + 1` bytes from a file; null if it is missing or unreadable. */
function readPrefix(full: string, maxBytes: number): string | null {
    try {
        const fd = openSync(full, 'r');
        try {
            const buf = Buffer.alloc(maxBytes + 1);
            const n = readSync(fd, buf, 0, maxBytes + 1, 0);
            return buf.subarray(0, n).toString('utf8');
        } finally {
            closeSync(fd);
        }
    } catch {
        return null;
    }
}

/** Conflict-marker count in a worktree file (text only, up to the edit limit). */
export function conflictMarkerCount(worktree: string, rel: string): number {
    const text = readPrefix(join(worktree, rel), MAX_CONFLICT_FILE);
    if (text === null || text.includes('\0')) return 0;
    return countConflictMarkers(text);
}

export interface StartResult {
    /** Conflicted files; empty when the base merged cleanly (already committed). */
    files: string[];
    /** Uncommitted agent work that was committed first, so it is not lost. */
    committedWip: boolean;
}

export function startResolve(worktree: string, base: string, wipMessage: string, cleanMessage: string): StartResult {
    if (isMerging(worktree)) return { files: unmergedFiles(worktree), committedWip: false };
    let committedWip = false;
    if (git(worktree, 'status', '--porcelain').stdout.trim()) {
        gitOk(worktree, 'add', '-A');
        gitOk(worktree, 'commit', '-m', wipMessage);
        committedWip = true;
    }
    const merge = git(worktree, 'merge', '--no-ff', '--no-commit', base);
    if (merge.code !== 0 && !isMerging(worktree)) {
        throw gitError(`git merge ${base} failed:\n${`${merge.stdout}\n${merge.stderr}`.trim()}`, merge);
    }
    const files = unmergedFiles(worktree);
    if (!files.length && isMerging(worktree)) gitOk(worktree, 'commit', '--no-verify', '-m', cleanMessage);
    return { files, committedWip };
}

const stage = (worktree: string, n: 1 | 2 | 3, rel: string): string | null => {
    const r = git(worktree, 'show', `:${n}:${rel}`);
    return r.code === 0 ? r.stdout : null;
};

export interface ConflictFile {
    path: string;
    /** The task branch's version; null if the task deleted it. */
    ours: string | null;
    /** The base's version; null if the base deleted it. */
    theirs: string | null;
    /** The merge ancestor's version; null if it did not exist before. */
    ancestor: string | null;
    /** The working copy with conflict markers; null when missing or binary. */
    working: string | null;
    markers: number;
    binary: boolean;
    too_big: boolean;
    /** Alias kept for older callers. */
    truncated: boolean;
}

export function conflictFile(worktree: string, rel: string): ConflictFile {
    const full = safePath(worktree, rel, unmergedFiles(worktree));
    const raw = readPrefix(full, MAX_CONFLICT_FILE + 1);
    const binary = raw?.includes('\0') === true;
    const working = binary ? null : raw;
    const too_big = raw !== null && raw.length > MAX_CONFLICT_FILE;
    return {
        path: rel,
        ours: stage(worktree, 2, rel),
        theirs: stage(worktree, 3, rel),
        ancestor: stage(worktree, 1, rel),
        working,
        markers: working ? countConflictMarkers(working) : 0,
        binary,
        too_big,
        truncated: too_big,
    };
}

export type ConflictResolution = 'ours' | 'theirs' | 'content' | 'delete';

export function resolveConflict(worktree: string, rel: string, mode: ConflictResolution, content?: string): void {
    const full = safePath(worktree, rel, unmergedFiles(worktree));
    if (mode === 'ours' || mode === 'theirs') {
        const n = mode === 'ours' ? 2 : 3;
        if (stage(worktree, n, rel) === null) {
            // That side deleted the file.
            gitOk(worktree, 'rm', '-q', '--', rel);
        } else {
            gitOk(worktree, 'checkout', `--${mode}`, '--', rel);
            gitOk(worktree, 'add', '--', rel);
        }
        return;
    }
    if (mode === 'content') {
        if (content === undefined || content === null) {
            throw appError('conflict/invalid', 'content is required');
        }
        if (MARKER.test(content)) {
            throw appError(
                'conflict/invalid',
                'the file still has conflict markers (<<<<<<<, =======, >>>>>>>); remove them first'
            );
        }
        if (content.includes('\0')) throw appError('conflict/invalid', 'content cannot contain NUL bytes');
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, content, 'utf8');
        gitOk(worktree, 'add', '--', rel);
        return;
    }
    if (mode === 'delete') {
        gitOk(worktree, 'rm', '-q', '--', rel);
        if (existsSync(full)) unlinkSync(full);
        return;
    }
    throw appError('conflict/invalid', `unknown resolution: ${String(mode)}`);
}

export type Resolution = { keep: 'ours' } | { keep: 'theirs' } | { content: string } | { delete: true };

export function resolveFile(worktree: string, rel: string, how: Resolution): void {
    if ('delete' in how) {
        resolveConflict(worktree, rel, 'delete');
        return;
    }
    if ('content' in how) {
        resolveConflict(worktree, rel, 'content', how.content);
        return;
    }
    resolveConflict(worktree, rel, how.keep);
}

/** Commit the merge. Refuses while conflicts or markers remain anywhere in the touched or staged files. */
export function finishResolve(worktree: string, message: string, touched: string[] = []): string {
    if (!isMerging(worktree)) throw appError('conflict/invalid', 'no merge in progress');
    const left = unmergedFiles(worktree);
    if (left.length) throw appError('conflict/conflict', `still conflicted: ${left.join(', ')}`);
    const staged = git(worktree, 'diff', '--cached', '--name-only', '-z')
        .stdout.split('\0')
        .filter((rel) => rel.trim());
    const paths = [...new Set([...staged, ...touched])];
    const withMarkers = paths.filter((rel) => {
        const full = join(worktree, rel);
        const raw = readPrefix(full, MAX_CONFLICT_FILE);
        return raw !== null && !raw.includes('\0') && MARKER.test(raw);
    });
    if (withMarkers.length) {
        throw appError('conflict/conflict', `conflict markers left in: ${withMarkers.join(', ')}`);
    }
    gitOk(worktree, 'commit', '--no-verify', '-m', message);
    return gitOk(worktree, 'rev-parse', 'HEAD');
}

/** Abort the in-progress merge, if any. */
export function abortResolve(worktree: string): void {
    abortMerge(worktree);
}
