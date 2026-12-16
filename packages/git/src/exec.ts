import { appError, type RunResult, run, runSync } from '@akoso/shared';

/** A git command that failed; `extra.result` carries the raw result when known. */
export function gitError(message: string, result?: RunResult) {
    return appError('git/failed', message, result ? { result } : undefined);
}

/** Never prompt for credentials: a background push must fail, not hang. */
export const GIT_NET_ENV = { GIT_TERMINAL_PROMPT: '0' };

const describe = (args: string[], r: RunResult) =>
    `git ${args.join(' ')} failed (exit ${r.code}):\n${`${r.stdout}\n${r.stderr}`.trim()}`;

/** Run git in `repo` and return the result, whatever the exit code. */
export function git(repo: string, ...args: string[]): RunResult {
    return runSync(['git', '-C', repo, ...args]);
}

/** Run git and throw a git/failed appError on a nonzero exit. Returns trimmed stdout. */
export function gitOk(repo: string, ...args: string[]): string {
    const result = git(repo, ...args);
    if (result.code !== 0) throw gitError(describe(args, result), result);
    return result.stdout.trim();
}

/** Network git (ls-remote, push, fetch): async, no prompts, with a timeout. */
export async function gitNet(repo: string, args: string[], timeoutMs: number): Promise<RunResult> {
    return run(['git', '-C', repo, ...args], { env: GIT_NET_ENV, timeoutMs });
}
