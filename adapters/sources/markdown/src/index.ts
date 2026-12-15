import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineSource } from '@alakoso/adapter-sdk';
import { writeFileAtomic } from '@alakoso/shared';
import { parseMarkdown, tickMarkdown } from './parse';

export { cleanTitle, type ParsedTask, parseMarkdown, tickMarkdown } from './parse';

/** Options from the project config's `tasks` block. */
interface Options {
    file?: string;
    id_regex?: string;
    /** Appended to a ticked line, e.g. " ✅". */
    suffix?: string;
}

const DEFAULT_ID = '[A-Z]+-?\\d+(?:\\.\\d+)*';

export default defineSource({
    id: 'markdown',
    displayName: 'Markdown plan (checklist)',
    async load(ctx) {
        const opts = ctx.options as Options;
        const file = opts.file || 'docs/PLAN.md';
        const path = join(ctx.repo, file);
        if (!existsSync(path)) return [];
        return parseMarkdown(readFileSync(path, 'utf8'), opts.id_regex || DEFAULT_ID, file).map(
            ({ line: _l, raw: _r, ...task }) => task
        );
    },
    async markDone(ctx, task) {
        const opts = ctx.options as Options;
        const path = join(ctx.repo, opts.file || 'docs/PLAN.md');
        if (!existsSync(path)) return false;
        const next = tickMarkdown(readFileSync(path, 'utf8'), task.key, opts.suffix ?? '');
        if (next === null) return false;
        writeFileAtomic(path, next);
        return true;
    },
});
