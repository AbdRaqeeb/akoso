/** Merging task branches into the base, and the trial merge used by the integration gate. */

import { GitError, git, gitOk } from './exec';
import { branchExists, currentBranch, isClean, rev } from './repo';

/**
 * Squash-merge `branch` into `base` in the main checkout and commit.
 * Requires a clean base. On conflict or a refused commit the base is reset to
 * its pre-merge state (a squash has no MERGE_HEAD, so `merge --abort` would do
 * nothing) and the branch keeps its work. Returns the new commit.
 */
export function squashMerge(repo: string, branch: string, base: string, message: string): string {
    const { clean, status } = isClean(repo);
    if (!clean) throw new GitError(`main checkout is not clean; commit or stash first:\n${status}`);
    if (currentBranch(repo) !== base) gitOk(repo, 'checkout', base);
    const merged = git(repo, 'merge', '--squash', branch);
    if (merged.code !== 0) {
        git(repo, 'reset', '--hard', 'HEAD');
        throw new GitError(`squash merge failed:\n${`${merged.stdout}\n${merged.stderr}`.trim()}`, merged);
    }
    const committed = git(repo, 'commit', '-m', message);
    if (committed.code !== 0) {
        git(repo, 'reset', '--hard', 'HEAD');
        const nothing = /nothing to commit|no changes added/.test(committed.stdout + committed.stderr);
        throw new GitError(
            nothing
                ? `${branch} has no changes against ${base}`
                : `commit failed:\n${`${committed.stdout}\n${committed.stderr}`.trim()}`,
            committed
        );
    }
    return rev(repo);
}

/** Files that would conflict merging `branch` into `base`, without touching any checkout. */
export function predictConflicts(repo: string, base: string, branch: string): string[] {
    if (!base || !branch || !branchExists(repo, branch)) return [];
    const result = git(repo, 'merge-tree', '--write-tree', '--name-only', '--no-messages', base, branch);
    if (result.code === 0) return [];
    return result.stdout
        .trim()
        .split('\n')
        .slice(1) // first line is the tree id
        .filter((l) => l.trim());
}

export type TrialMerge = 'up_to_date' | 'merged' | 'conflict';

/**
 * Merge `base` into the worktree without committing, so checks can run on
 * the combined tree. Always call `abortMerge` afterwards. A conflict is
 * aborted here already.
 */
export function trialMerge(worktree: string, base: string): TrialMerge {
    const result = git(worktree, 'merge', '--no-commit', '--no-ff', base);
    if (result.code !== 0) {
        git(worktree, 'merge', '--abort');
        return 'conflict';
    }
    return /Already up to date/i.test(result.stdout) ? 'up_to_date' : 'merged';
}

export const isMerging = (worktree: string): boolean =>
    git(worktree, 'rev-parse', '-q', '--verify', 'MERGE_HEAD').code === 0;

export function abortMerge(worktree: string): void {
    if (isMerging(worktree)) git(worktree, 'merge', '--abort');
}
