/** akoso comment KEY "text" — post a human reply on a task's thread. */

import { parseArgs } from 'node:util';
import { newIssueServiceFromDb } from '@akoso/core';
import { resolveProject, usageError, withDatabase } from '../context';
import { output } from '../output';

const USAGE = `Usage: akoso comment KEY "text" [-p PROJECT] [--author NAME] [--json]

Post a human comment on a task's thread. If the latest run asked a question
(state waiting), the scheduler resumes it in the same worktree with your reply.`;

export function comment(argv: string[]): number {
    const { values, positionals } = parseArgs({
        args: argv,
        options: {
            project: { type: 'string', short: 'p' },
            author: { type: 'string' },
            help: { type: 'boolean', short: 'h' },
            json: { type: 'boolean' },
        },
        allowPositionals: true,
    });
    if (values.help || positionals.length < 2) {
        if (values.help) {
            output.log(USAGE);
            return 0;
        }
        throw usageError('usage: akoso comment KEY "text"');
    }
    const [key, ...words] = positionals;
    const text = words.join(' ').trim();
    if (!key || !text) throw usageError('usage: akoso comment KEY "text"');
    return withDatabase((db) => {
        const project = resolveProject(db, values.project).project;
        const author = values.author ?? process.env.USER ?? process.env.USERNAME ?? 'you';
        const made = newIssueServiceFromDb({ DB: db }).comment(project, key as string, {
            author,
            authorKind: 'human',
            body: text,
        });
        output.log(values.json ? JSON.stringify(made, null, 2) : `Commented on ${key}`);
        return 0;
    });
}
