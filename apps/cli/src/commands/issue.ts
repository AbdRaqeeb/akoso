import { output } from '../output';
/** akoso issue new|list|show|edit|close|comment|next */

import { parseArgs } from 'node:util';
import { type Issue, newIssueServiceFromDb, PRIORITY_LABELS } from '@akoso/core';
import type { IssueStatus } from '@akoso/db';
import { isAppError } from '@akoso/shared';
import { resolveProject, usageError, withDatabase } from '../context';

const USAGE = `Usage: akoso issue <command> [options]   (-p PROJECT, or run inside the repo)

  new "Title" [--body B] [--accept A]... [--label L]... [--priority 0-4]
              [--assignee NAME] [--parent KEY] [--blocked-by KEY]... [--status S]
  list        [--status S] [--label L] [--assignee NAME] [--search TEXT] [--all] [--json]
  show KEY    [--json]
  edit KEY    [--title T] [--body B] [--status S] [--priority 0-4] [--assignee NAME|-]
              [--label L]... (replaces labels) [--parent KEY|-] [--blocked-by KEY]... [--unblock KEY]...
  close KEY   [--cancel]
  comment KEY "text" [--author NAME]
  next        Show the issue an agent would pick next`;

const common = { project: { type: 'string', short: 'p' }, json: { type: 'boolean' } } as const;

function parse<T extends Record<string, { type: 'string' | 'boolean'; multiple?: boolean; short?: string }>>(
    argv: string[],
    options: T
) {
    return parseArgs({ args: argv, options: { ...common, ...options }, allowPositionals: true });
}

function priority(value: string | undefined): number | undefined {
    if (value === undefined) return undefined;
    const byName = PRIORITY_LABELS.indexOf(value as (typeof PRIORITY_LABELS)[number]);
    const n = byName >= 0 ? byName : Number(value);
    if (!Number.isInteger(n)) throw usageError(`priority must be 0-4 or one of: ${PRIORITY_LABELS.join(', ')}`);
    return n;
}

const nullable = (value: string | undefined) => (value === '-' ? null : value);

function line(issue: Issue): string {
    const bits = [
        issue.key.padEnd(8),
        issue.status.padEnd(11),
        `P${issue.priority}`,
        issue.title,
        issue.assignee ? `@${issue.assignee}` : '',
        issue.labels.length ? `[${issue.labels.join(', ')}]` : '',
        issue.blockedBy.length ? `(waits on ${issue.blockedBy.join(', ')})` : '',
    ];
    return bits.filter(Boolean).join('  ');
}

export function issue(argv: string[]): number {
    const [sub, ...rest] = argv;
    if (!sub || sub === 'help' || sub === '--help') {
        output.log(USAGE);
        return sub ? 0 : 2;
    }
    return withDatabase((db) => {
        const issues = newIssueServiceFromDb({ DB: db });
        const project = (name: string | undefined) => resolveProject(db, name).project;
        try {
            switch (sub) {
                case 'new': {
                    const { values, positionals } = parse(rest, {
                        body: { type: 'string' },
                        accept: { type: 'string', multiple: true },
                        label: { type: 'string', multiple: true },
                        priority: { type: 'string' },
                        assignee: { type: 'string' },
                        parent: { type: 'string' },
                        'blocked-by': { type: 'string', multiple: true },
                        status: { type: 'string' },
                        key: { type: 'string' },
                    });
                    const title = positionals.join(' ');
                    if (!title) throw usageError('usage: akoso issue new "Title" [options]');
                    const created = issues.create({
                        project: project(values.project),
                        key: values.key,
                        title,
                        body: values.body,
                        acceptance: values.accept,
                        labels: values.label,
                        priority: priority(values.priority),
                        assignee: values.assignee,
                        parentKey: values.parent,
                        blockedBy: values['blocked-by'],
                        status: values.status as IssueStatus | undefined,
                    });
                    output.log(
                        values.json ? JSON.stringify(created, null, 2) : `Created ${created.key}: ${created.title}`
                    );
                    return 0;
                }
                case 'list': {
                    const { values } = parse(rest, {
                        status: { type: 'string', multiple: true },
                        label: { type: 'string' },
                        assignee: { type: 'string' },
                        search: { type: 'string' },
                        all: { type: 'boolean' },
                    });
                    const status = (values.status ??
                        (values.all ? undefined : ['backlog', 'todo', 'in_progress', 'in_review', 'blocked'])) as
                        | IssueStatus[]
                        | undefined;
                    const rows = issues.list({
                        project: project(values.project),
                        status,
                        label: values.label,
                        assignee: values.assignee,
                        text: values.search,
                    });
                    if (values.json) output.log(JSON.stringify(rows, null, 2));
                    else if (!rows.length) output.log('No issues. Create one with `akoso issue new "Title"`.');
                    else for (const row of rows) output.log(line(row));
                    return 0;
                }
                case 'show': {
                    const { values, positionals } = parse(rest, {});
                    const key = positionals[0];
                    if (!key) throw usageError('usage: akoso issue show KEY');
                    const name = project(values.project);
                    const found = issues.require(name, key);
                    const comments = issues.comments(name, key);
                    if (values.json) {
                        output.log(JSON.stringify({ ...found, comments }, null, 2));
                        return 0;
                    }
                    output.log(`${found.key}  ${found.title}`);
                    output.log(
                        `status ${found.status} · priority ${PRIORITY_LABELS[found.priority]} · ${found.assignee ? `@${found.assignee}` : 'unassigned'} · source ${found.source}`
                    );
                    if (found.parentKey) output.log(`part of ${found.parentKey}`);
                    if (found.blockedBy.length) output.log(`waits on ${found.blockedBy.join(', ')}`);
                    if (found.labels.length) output.log(`labels ${found.labels.join(', ')}`);
                    if (found.lockedBy) output.log(`checked out by ${found.lockedBy} since ${found.lockedAt}`);
                    if (found.body) output.log(`\n${found.body}`);
                    if (found.acceptance.length)
                        output.log(`\nAcceptance:\n${found.acceptance.map((a) => `  - ${a}`).join('\n')}`);
                    if (comments.length) {
                        output.log('\nComments:');
                        for (const c of comments)
                            output.log(
                                `  ${c.createdAt} ${c.author}${c.authorKind === 'agent' ? ' (agent)' : ''}: ${c.body}`
                            );
                    }
                    return 0;
                }
                case 'edit': {
                    const { values, positionals } = parse(rest, {
                        title: { type: 'string' },
                        body: { type: 'string' },
                        status: { type: 'string' },
                        priority: { type: 'string' },
                        assignee: { type: 'string' },
                        label: { type: 'string', multiple: true },
                        parent: { type: 'string' },
                        'blocked-by': { type: 'string', multiple: true },
                        unblock: { type: 'string', multiple: true },
                    });
                    const key = positionals[0];
                    if (!key) throw usageError('usage: akoso issue edit KEY [options]');
                    const name = project(values.project);
                    let updated = issues.update(name, key, {
                        title: values.title,
                        body: values.body,
                        status: values.status as IssueStatus | undefined,
                        priority: priority(values.priority),
                        assignee: nullable(values.assignee),
                        labels: values.label,
                        parentKey: nullable(values.parent),
                    });
                    for (const blocker of values['blocked-by'] ?? []) updated = issues.addBlocker(name, key, blocker);
                    for (const blocker of values.unblock ?? []) updated = issues.removeBlocker(name, key, blocker);
                    output.log(values.json ? JSON.stringify(updated, null, 2) : line(updated));
                    return 0;
                }
                case 'close': {
                    const { values, positionals } = parse(rest, { cancel: { type: 'boolean' } });
                    const key = positionals[0];
                    if (!key) throw usageError('usage: akoso issue close KEY [--cancel]');
                    const closed = issues.setStatus(project(values.project), key, values.cancel ? 'cancelled' : 'done');
                    output.log(`${closed.key} is ${closed.status}`);
                    return 0;
                }
                case 'comment': {
                    const { values, positionals } = parse(rest, { author: { type: 'string' } });
                    const [key, ...words] = positionals;
                    if (!key || !words.length) throw usageError('usage: akoso issue comment KEY "text"');
                    const author = values.author ?? process.env.USER ?? process.env.USERNAME ?? 'you';
                    issues.comment(project(values.project), key, { author, body: words.join(' ') });
                    output.log(`Commented on ${key}`);
                    return 0;
                }
                case 'next': {
                    const { values } = parse(rest, {});
                    const next = issues.ready(project(values.project))[0];
                    if (values.json) output.log(JSON.stringify(next ?? null, null, 2));
                    else
                        output.log(
                            next
                                ? line(next)
                                : 'Nothing ready: every todo issue is done, checked out, or waiting on another.'
                        );
                    return 0;
                }
                default:
                    throw usageError(`unknown issue command: ${sub}\n\n${USAGE}`);
            }
        } catch (error) {
            if (isAppError(error) && error.code.startsWith('issue/')) throw usageError(error.message, 1);
            throw error;
        }
    });
}
