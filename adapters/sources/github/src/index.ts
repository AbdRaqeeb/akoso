/**
 * GitHub issues through the `gh` CLI (must be installed and signed in).
 * Imports open issues; when `label` is set (default "agent"), only issues with
 * that label. Keys are `#<number>`. Ticking closes the issue with a comment.
 */

import { defineSource, type SourceTask } from '@alakoso/adapter-sdk';
import { run } from '@alakoso/shared';

interface GhIssue {
    number: number;
    title: string;
    body: string | null;
    url: string;
    labels: { name: string }[];
}

interface Options {
    /** Only issues with this label. "" imports every open issue. Default "agent". */
    label?: string;
    limit?: number;
    /** Optional owner/repo; default is the repo's own remote. */
    repo?: string;
}

const ACCEPT_LINE = /^\s*[-*]?\s*(?:\[[ xX]\]\s*)?accept(ance)?\b/i;
const ACCEPT_PREFIX = /^\s*[-*]?\s*(?:\[[ xX]\]\s*)?accept(ance)?\s*[:\-–]?\s*/i;

export function toTask(issue: GhIssue, position: number): SourceTask {
    const body = issue.body ?? '';
    return {
        key: `#${issue.number}`,
        title: issue.title.replace(/\s+/g, ' ').trim() || `#${issue.number}`,
        body: body.trim(),
        acceptance: body
            .split('\n')
            .filter((l) => ACCEPT_LINE.test(l))
            .map((l) => l.replace(ACCEPT_PREFIX, '').trim())
            .filter(Boolean),
        state: 'open',
        position,
        ref: issue.url,
        labels: issue.labels.map((l) => l.name),
    };
}

const repoArgs = (opts: Options) => (opts.repo ? ['--repo', opts.repo] : []);

export default defineSource({
    id: 'github',
    displayName: 'GitHub issues (gh)',
    async load(ctx) {
        const opts = ctx.options as Options;
        const label = opts.label ?? 'agent';
        const args = [
            'gh',
            'issue',
            'list',
            '--state',
            'open',
            '--limit',
            String(opts.limit ?? 200),
            '--json',
            'number,title,body,url,labels',
            ...repoArgs(opts),
        ];
        if (label) args.push('--label', label);
        const result = await run(args, { cwd: ctx.repo, timeoutMs: 60_000 });
        if (result.code !== 0)
            throw new Error(`gh issue list failed: ${(result.stderr || result.stdout).trim().slice(0, 500)}`);
        const issues = JSON.parse(result.stdout || '[]') as GhIssue[];
        return issues.sort((a, b) => a.number - b.number).map(toTask);
    },
    async markDone(ctx, task) {
        const number = task.key.replace(/^#/, '');
        if (!/^\d+$/.test(number)) return false;
        const result = await run(
            [
                'gh',
                'issue',
                'close',
                number,
                '--comment',
                'Done by Alákòóso: merged into the base branch.',
                ...repoArgs(ctx.options as Options),
            ],
            { cwd: ctx.repo, timeoutMs: 60_000 }
        );
        return result.code === 0;
    },
});
