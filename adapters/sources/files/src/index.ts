/**
 * A folder of markdown files, one task per file (default `.alakoso/tasks`).
 * The file name (without .md) is the key; the first heading is the title.
 * Done when the name contains `.done` or the file has a `status: done` line.
 * Ticking writes `status: done` into the file.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { defineSource, type SourceTask } from '@alakoso/adapter-sdk';
import { writeFileAtomic } from '@alakoso/shared';

const ACCEPT_LINE = /^\s*[-*]?\s*accept(ance)?\b/i;
const ACCEPT_PREFIX = /^accept(ance)?\s*[:\-–]?\s*/i;
const STATUS_LINE = /^status:\s*(\S+)/im;

const cleanTitle = (s: string) =>
    s
        .replace(/\s+/g, ' ')
        .replace(/^[ \t\-—:.]+|[ \t\-—:.]+$/g, '')
        .replaceAll('**', '');

export function parseTaskFile(name: string, text: string, position: number, ref?: string): SourceTask {
    const key = basename(name, '.md').replace(/\.done$/, '');
    const heading = text.split('\n').find((l) => l.startsWith('#'));
    const title = (heading ? cleanTitle(heading.replace(/^#+/, '')) : '') || key;
    const status = STATUS_LINE.exec(text)?.[1]?.toLowerCase();
    let state: SourceTask['state'] = 'open';
    if (name.includes('.done') || status === 'done') state = 'done';
    else if (status === 'blocked') state = 'blocked';
    else if (status === 'cancelled' || status === 'dropped') state = 'cancelled';
    const acceptance = text
        .split('\n')
        .filter((l) => ACCEPT_LINE.test(l))
        .map((l) =>
            l
                .trim()
                .replace(/^[-*\s]+/, '')
                .replace(ACCEPT_PREFIX, '')
                .trim()
        )
        .filter(Boolean);
    return { key, title, body: text.trim(), acceptance, state, position, ref };
}

interface Options {
    file?: string;
}

const dirOf = (repo: string, opts: Options) => join(repo, opts.file || '.alakoso/tasks');

export default defineSource({
    id: 'files',
    displayName: 'Folder of task files',
    async load(ctx) {
        const dir = dirOf(ctx.repo, ctx.options as Options);
        if (!existsSync(dir)) return [];
        return readdirSync(dir)
            .filter((n) => n.endsWith('.md') && !['readme.md', 'index.md'].includes(n.toLowerCase()))
            .sort()
            .map((name, index) =>
                parseTaskFile(
                    name,
                    readFileSync(join(dir, name), 'utf8'),
                    index,
                    join(ctx.options.file ? String(ctx.options.file) : '.alakoso/tasks', name)
                )
            );
    },
    async markDone(ctx, task) {
        const dir = dirOf(ctx.repo, ctx.options as Options);
        const path = [join(dir, `${task.key}.md`), join(dir, `${task.key}.done.md`)].find((p) => existsSync(p));
        if (!path) return false;
        const text = readFileSync(path, 'utf8');
        const status = STATUS_LINE.exec(text);
        if (status?.[1]?.toLowerCase() === 'done' || path.endsWith('.done.md')) return false;
        writeFileAtomic(
            path,
            status ? text.replace(STATUS_LINE, 'status: done') : `${text.trimEnd()}\n\nstatus: done\n`
        );
        return true;
    },
});
