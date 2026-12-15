/**
 * Resolving a task branch's conflicts with the base, inside the task's own
 * worktree (never the main checkout):
 *
 *   startResolve  merge the base into the branch, leaving conflicts staged
 *   conflictFile  ours (the task), theirs (the base) and the working copy
 *   resolveFile   keep ours / keep theirs / save content / delete, then stage
 *   finishResolve refuse while unmerged paths or markers remain, then commit
 *   abortMerge    give up (from merge.ts)
 *
 * Afterwards the branch already contains the base, so its squash merge is clean.
 */

import { existsSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { GitError, git, gitOk } from './exec';
import { isMerging } from './merge';

const MARKER = /^(<{7}|={7}|>{7})( |$)/m;
const MAX_FILE = 400_000;

export const unmergedFiles = (worktree: string): string[] =>
    git(worktree, 'diff', '--name-only', '--diff-filter=U')
        .stdout.split('\n')
        .filter((l) => l.trim());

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
        throw new GitError(`git merge ${base} failed:\n${`${merge.stdout}\n${merge.stderr}`.trim()}`, merge);
    }
    const files = unmergedFiles(worktree);
    if (!files.length && isMerging(worktree)) gitOk(worktree, 'commit', '-m', cleanMessage);
    return { files, committedWip };
}

/** Resolve `rel` to an absolute path inside the worktree; refuses anything that escapes it. */
function safePath(worktree: string, rel: string, allowed: string[]): string {
    if (!allowed.includes(rel)) throw new GitError(`${rel} is not a conflicted file`);
    const root = realpathSync(worktree);
    const full = join(root, rel);
    if (!full.startsWith(root + sep)) throw new GitError('path escapes the worktree');
    return full;
}

const stage = (worktree: string, n: 2 | 3, rel: string): string | null => {
    const r = git(worktree, 'show', `:${n}:${rel}`);
    return r.code === 0 ? r.stdout : null;
};

export interface ConflictFile {
    path: string;
    /** The task branch's version; null if the task deleted it. */
    ours: string | null;
    /** The base's version; null if the base deleted it. */
    theirs: string | null;
    /** The working copy with conflict markers. */
    working: string;
    markers: number;
    truncated: boolean;
}

export function conflictFile(worktree: string, rel: string): ConflictFile {
    const full = safePath(worktree, rel, unmergedFiles(worktree));
    const text = existsSync(full) ? readFileSync(full, 'utf8') : '';
    return {
        path: rel,
        ours: stage(worktree, 2, rel),
        theirs: stage(worktree, 3, rel),
        working: text.slice(0, MAX_FILE),
        markers: (text.match(/^<{7}( |$)/gm) ?? []).length,
        truncated: text.length > MAX_FILE,
    };
}

export type Resolution = { keep: 'ours' } | { keep: 'theirs' } | { content: string } | { delete: true };

export function resolveFile(worktree: string, rel: string, how: Resolution): void {
    const full = safePath(worktree, rel, unmergedFiles(worktree));
    if ('delete' in how) {
        git(worktree, 'rm', '-q', '--', rel);
        if (existsSync(full)) unlinkSync(full);
        return;
    }
    let content: string | null;
    if ('content' in how) content = how.content;
    else content = stage(worktree, how.keep === 'ours' ? 2 : 3, rel);
    if (content === null) {
        // That side deleted the file: keeping it means deleting.
        git(worktree, 'rm', '-q', '--', rel);
        return;
    }
    if (MARKER.test(content)) throw new GitError(`${rel} still has conflict markers`);
    writeFileSync(full, content);
    gitOk(worktree, 'add', '--', rel);
}

/** Commit the merge. Refuses while conflicts or markers remain anywhere in the touched files. */
export function finishResolve(worktree: string, message: string, touched: string[]): string {
    if (!isMerging(worktree)) throw new GitError('no merge in progress');
    const left = unmergedFiles(worktree);
    if (left.length) throw new GitError(`still conflicted: ${left.join(', ')}`);
    const withMarkers = touched.filter((rel) => {
        const full = join(worktree, rel);
        return existsSync(full) && MARKER.test(readFileSync(full, 'utf8'));
    });
    if (withMarkers.length) throw new GitError(`conflict markers left in: ${withMarkers.join(', ')}`);
    gitOk(worktree, 'commit', '-m', message);
    return gitOk(worktree, 'rev-parse', 'HEAD');
}
