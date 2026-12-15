/** Git facts for the dashboard. Local only: no network calls. */

import { git } from './exec';
import { currentBranch, isClean } from './repo';
import { listWorktrees, type WorktreeInfo } from './worktree';

/** Best-effort web URL for a git remote (GitHub, GitLab, Bitbucket and friends). */
export function remoteLink(url: string): string {
    const u = (url || '').trim();
    if (!u) return '';
    const strip = (s: string) => s.replace(/\.git$/, '');
    if (u.startsWith('git@') && u.includes(':')) {
        const [host, path] = u.slice(4).split(/:(.*)/s);
        return `https://${host}/${strip(path ?? '')}`;
    }
    if (u.startsWith('ssh://')) {
        let rest = u.slice(6);
        const first = rest.split('/')[0] ?? '';
        if (first.includes('@')) rest = rest.slice(rest.indexOf('@') + 1);
        const slash = rest.indexOf('/');
        const host = (slash < 0 ? rest : rest.slice(0, slash)).replace(/:\d+$/, '');
        return `https://${host}/${strip(slash < 0 ? '' : rest.slice(slash + 1))}`;
    }
    if (/^https?:\/\//.test(u)) return strip(u.replace(/\/\/[^@/]+@/, '//')); // drop embedded credentials
    return '';
}

export interface BranchInfo {
    name: string;
    sha: string;
    upstream: string;
    track: string;
    when: string;
    subject: string;
    current: boolean;
}

export interface Inventory {
    remotes: { name: string; url: string; link: string }[];
    branches: BranchInfo[];
    worktrees: WorktreeInfo[];
}

export function inventory(repo: string): Inventory {
    const remotes: Inventory['remotes'] = [];
    for (const line of git(repo, 'remote', '-v').stdout.split('\n')) {
        const [name, url] = line.split(/\s+/);
        if (name && url && !remotes.some((r) => r.name === name)) remotes.push({ name, url, link: remoteLink(url) });
    }
    const current = currentBranch(repo);
    const fmt =
        '%(refname:short)%00%(objectname:short)%00%(upstream:short)%00%(upstream:track)%00%(committerdate:relative)%00%(subject)';
    const branches: BranchInfo[] = [];
    for (const line of git(repo, 'for-each-ref', `--format=${fmt}`, 'refs/heads').stdout.split('\n')) {
        if (!line.trim()) continue;
        const [name = '', sha = '', upstream = '', track = '', when = '', subject = ''] = line.split('\0');
        branches.push({ name, sha, upstream, track, when, subject, current: name === current });
    }
    branches.sort((a, b) => Number(b.current) - Number(a.current) || a.name.localeCompare(b.name));
    return { remotes, branches, worktrees: listWorktrees(repo) };
}

export interface RepoDetail {
    branch: string;
    head: string;
    short: string;
    subject: string;
    when: string;
    clean: boolean;
    changes: number;
    status: string[];
    remote: string;
    remoteName: string;
    remoteLink: string;
    upstream: string;
    ahead: number | null;
    behind: number | null;
    worktrees: number;
    branchCount: number;
}

export function detail(repo: string): RepoDetail {
    const out = (...args: string[]) => git(repo, ...args).stdout.trim();
    const { clean, status } = isClean(repo);
    const lines = status.split('\n').filter((l) => l.trim());
    let remoteName = out('remote', 'get-url', 'origin') ? 'origin' : (out('remote').split('\n')[0] ?? '');
    const remote = remoteName ? out('remote', 'get-url', remoteName) : '';
    if (!remote) remoteName = '';
    const upstream = out('rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}');
    let ahead: number | null = null;
    let behind: number | null = null;
    if (upstream) {
        const [b, a] = out('rev-list', '--left-right', '--count', `${upstream}...HEAD`).split(/\s+/).map(Number);
        if (a !== undefined && b !== undefined && !Number.isNaN(a) && !Number.isNaN(b)) {
            ahead = a;
            behind = b;
        }
    }
    return {
        branch: currentBranch(repo),
        head: out('rev-parse', 'HEAD'),
        short: out('rev-parse', '--short', 'HEAD'),
        subject: out('log', '-1', '--pretty=%s'),
        when: out('log', '-1', '--pretty=%cr'),
        clean,
        changes: lines.length,
        status: lines.slice(0, 20),
        remote,
        remoteName,
        remoteLink: remoteLink(remote),
        upstream,
        ahead,
        behind,
        worktrees: listWorktrees(repo).length,
        branchCount: out('for-each-ref', '--format=%(refname:short)', 'refs/heads')
            .split('\n')
            .filter((l) => l.trim()).length,
    };
}
