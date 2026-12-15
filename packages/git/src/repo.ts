/** Read-only facts about a repo. */

import { git, gitOk } from './exec';

export const rev = (repo: string, ref = 'HEAD'): string => gitOk(repo, 'rev-parse', ref);
export const currentBranch = (repo: string): string => git(repo, 'branch', '--show-current').stdout.trim();
export const branchExists = (repo: string, branch: string): boolean =>
    git(repo, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`).code === 0;
export const isAncestor = (repo: string, ancestor: string, descendant: string): boolean =>
    git(repo, 'merge-base', '--is-ancestor', ancestor, descendant).code === 0;
export const mergeBase = (repo: string, a: string, b: string): string => git(repo, 'merge-base', a, b).stdout.trim();

/**
 * Content-based cleanliness. `git status` flags files whose timestamps changed
 * even when the content did not (dev servers touch generated files); the diff
 * against the index is the authority. Untracked files are ignored unless asked.
 */
export function isClean(repo: string, includeUntracked = false): { clean: boolean; status: string } {
    let clean = git(repo, 'diff', '--quiet').code === 0 && git(repo, 'diff', '--cached', '--quiet').code === 0;
    if (includeUntracked && git(repo, 'ls-files', '--others', '--exclude-standard').stdout.trim()) clean = false;
    return { clean, status: git(repo, 'status', '--porcelain').stdout.trim() };
}

export function commitCount(worktree: string, base: string): number {
    return Number(git(worktree, 'rev-list', '--count', `${base}..HEAD`).stdout.trim()) || 0;
}

export function changedFiles(worktree: string, base: string): string[] {
    return git(worktree, 'diff', '--name-only', `${base}...HEAD`)
        .stdout.split('\n')
        .filter((l) => l.trim());
}

export interface DiffStat {
    files: number;
    insertions: number;
    deletions: number;
}

export function diffStat(worktree: string, base: string): DiffStat {
    const stat: DiffStat = { files: 0, insertions: 0, deletions: 0 };
    for (const line of git(worktree, 'diff', '--numstat', `${base}...HEAD`).stdout.split('\n')) {
        const parts = line.split('\t');
        if (parts.length !== 3) continue;
        stat.files++;
        stat.insertions += Number(parts[0]) || 0; // binary files show "-"
        stat.deletions += Number(parts[1]) || 0;
    }
    return stat;
}

export const diff = (worktree: string, base: string): string => git(worktree, 'diff', `${base}...HEAD`).stdout;

/** Stage paths (or everything) and commit. False when there was nothing to commit or a hook refused. */
export function commitAll(repo: string, message: string, paths?: string[]): boolean {
    if (paths?.length) gitOk(repo, 'add', '--', ...paths);
    else gitOk(repo, 'add', '-A');
    return git(repo, 'commit', '-m', message).code === 0;
}
