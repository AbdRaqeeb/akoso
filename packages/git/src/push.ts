/** Pushing the base branch: fast-forward only, never forced, never prompting. */

import { git, gitNet } from './exec';
import { currentBranch, isAncestor, rev } from './repo';

export interface PushResult {
    ok: boolean;
    pushed: boolean;
    remote: string;
    branch: string;
    local?: string;
    remoteSha?: string;
    error?: string;
    output?: string;
}

export const remoteExists = (repo: string, remote = 'origin'): boolean =>
    git(repo, 'remote', 'get-url', remote).code === 0;

/** The remote branch's commit, '' if the branch does not exist there. Throws on network/auth failure. */
export async function remoteBranchSha(
    repo: string,
    remote: string,
    branch: string,
    timeoutMs = 45_000
): Promise<string> {
    const result = await gitNet(repo, ['ls-remote', '--heads', remote, branch], timeoutMs);
    if (result.code !== 0)
        throw new Error(`git ls-remote ${remote} ${branch} failed:\n${`${result.stdout}\n${result.stderr}`.trim()}`);
    for (const line of result.stdout.split('\n')) {
        const [sha, ref] = line.trim().split(/\s+/);
        if (sha && ref?.endsWith(`refs/heads/${branch}`)) return sha;
    }
    return '';
}

/**
 * Push `branch` to `remote` if the remote is behind. Refuses (and reports)
 * when the remote has commits the local branch does not: that needs a person.
 * Never throws; the result says what happened.
 */
export async function pushFastForward(
    repo: string,
    opts: { remote?: string; branch: string; noVerify?: boolean; timeoutMs?: number }
): Promise<PushResult> {
    const remote = opts.remote || 'origin';
    const result: PushResult = { ok: false, pushed: false, remote, branch: opts.branch };
    if (!remoteExists(repo, remote)) return { ...result, error: `remote ${remote} is not configured` };
    const onBranch = currentBranch(repo);
    if (onBranch !== opts.branch)
        return { ...result, error: `base checkout is on ${onBranch || 'a detached HEAD'}, not ${opts.branch}` };
    try {
        const local = rev(repo);
        const remoteSha = await remoteBranchSha(repo, remote, opts.branch);
        Object.assign(result, { local, remoteSha });
        if (remoteSha === local) return { ...result, ok: true };
        if (remoteSha && !isAncestor(repo, remoteSha, local)) {
            // Either the remote has new commits, or we do not even have its commit locally.
            return {
                ...result,
                error: `${remote}/${opts.branch} has commits that are not in the local branch; pull or rebase before pushing`,
            };
        }
        const args = ['push'];
        if (opts.noVerify ?? true) args.push('--no-verify');
        if (!remoteSha) args.push('-u');
        args.push(remote, `${opts.branch}:${opts.branch}`);
        const pushed = await gitNet(repo, args, opts.timeoutMs ?? 600_000);
        const output = `${pushed.stdout}\n${pushed.stderr}`.trim().slice(-2000);
        if (pushed.code !== 0) return { ...result, error: `git push failed:\n${output}`, output };
        return { ...result, ok: true, pushed: true, output };
    } catch (error) {
        return { ...result, error: (error instanceof Error ? error.message : String(error)).slice(-2000) };
    }
}
