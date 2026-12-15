/** One worktree and branch per task. */

import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { expand, killCwdProcesses, samePath, slug } from '@alakoso/shared';
import { GitError, git, gitOk } from './exec';
import { branchExists } from './repo';

/** Alákòóso's branch prefix. Different from aroom's `agent/` so both can run one project during the switch. */
export const BRANCH_PREFIX = 'alakoso/';
export const branchFor = (task: string): string => `${BRANCH_PREFIX}${slug(task)}`;

export interface WorktreeInfo {
    path: string;
    head: string;
    branch: string;
    detached: boolean;
    bare: boolean;
    locked: string;
}

export function listWorktrees(repo: string): WorktreeInfo[] {
    const out: WorktreeInfo[] = [];
    let block: Record<string, string> = {};
    const flush = () => {
        if (!block.worktree) return;
        out.push({
            path: block.worktree,
            head: (block.HEAD ?? '').slice(0, 7),
            branch: (block.branch ?? '').replace(/^refs\/heads\//, ''),
            detached: 'detached' in block,
            bare: 'bare' in block,
            locked: block.locked ?? '',
        });
    };
    for (const line of [...git(repo, 'worktree', 'list', '--porcelain').stdout.split('\n'), '']) {
        if (!line.trim()) {
            flush();
            block = {};
            continue;
        }
        const space = line.indexOf(' ');
        block[space < 0 ? line : line.slice(0, space)] = space < 0 ? '' : line.slice(space + 1);
    }
    return out;
}

export const worktreeExists = (repo: string, path: string): boolean =>
    listWorktrees(repo).some((w) => samePath(w.path, path));

/** Create `path` on a new `branch` from `base`. Refuses to reuse a leftover path or branch. */
export function addWorktree(repo: string, path: string, branch: string, base: string): string {
    const target = expand(path);
    if (existsSync(target)) {
        if (worktreeExists(repo, target)) {
            throw new GitError(`worktree already exists at ${target}. Resume or clean the task first.`);
        }
        throw new GitError(`path already exists and is not a worktree: ${target}`);
    }
    if (branchExists(repo, branch)) {
        throw new GitError(
            `branch ${branch} already exists. Resume the task, or delete it: git -C ${repo} branch -D ${branch}`
        );
    }
    mkdirSync(dirname(target), { recursive: true });
    gitOk(repo, 'worktree', 'add', '-b', branch, target, base);
    return target;
}

/**
 * Remove a worktree and optionally its branch. Processes still running inside
 * it (a verifier, a dev server) are stopped first, so they do not keep ports
 * and files open.
 */
export function removeWorktree(repo: string, path: string, branch?: string): void {
    const target = expand(path);
    killCwdProcesses(target);
    if (worktreeExists(repo, target)) git(repo, 'worktree', 'remove', '--force', target);
    git(repo, 'worktree', 'prune');
    if (branch && branchExists(repo, branch)) git(repo, 'branch', '-D', branch);
}
