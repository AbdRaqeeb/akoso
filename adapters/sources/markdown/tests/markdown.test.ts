import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import markdown, { cleanTitle, parseMarkdown, tickMarkdown } from '../src';

const PLAN = `# Plan

## Milestone 1

- [x] **M1.1 Set up the repo** — monorepo, CI
  - Accept: CI is green
- [ ] **M1.2 Auth** — sessions and login
  - Accept: a user can sign in
  - acceptance - a wrong password shows an error
  Notes that belong to M1.2.
- [ ] M1.3 Plain task — with a description
- [ ] 🔒 **M1.4 Waiting on vendor**
- [ ] **M1.5 Payments** [blocked]
- [ ] ~~M1.6 Dropped idea~~ dropped — split into M1.7
- [ ] not a task line, no id
- [ ] **M1.7 Mentions M1.2 in passing** — see M1.2.1 too

## Milestone 2

- [ ] **M2.1 Next**
`;

describe('parse', () => {
    const tasks = parseMarkdown(PLAN, 'M\\d+\\.\\d+', 'docs/PLAN.md');
    const byKey = Object.fromEntries(tasks.map((t) => [t.key, t]));

    test('finds every task with its state', () => {
        expect(tasks.map((t) => `${t.key}:${t.state}`)).toEqual([
            'M1.1:done',
            'M1.2:open',
            'M1.3:open',
            'M1.4:blocked',
            'M1.5:blocked',
            'M1.6:cancelled',
            'M1.7:open',
            'M2.1:open',
        ]);
    });

    test('titles, bodies, acceptance, refs', () => {
        expect(byKey['M1.2']).toMatchObject({
            title: 'Auth',
            acceptance: ['a user can sign in', 'a wrong password shows an error'],
            ref: 'docs/PLAN.md:7',
        });
        expect(byKey['M1.2']?.body).toContain('Notes that belong to M1.2.');
        expect(byKey['M1.3']?.title).toBe('Plain task');
        expect(byKey['M2.1']?.body).toBe('');
        expect(byKey['M1.6']?.title).toBe('Dropped idea');
        expect(byKey['M1.5']?.title).toBe('Payments');
    });

    test('cleanTitle trims dashes and caps length', () => {
        expect(cleanTitle('  — **Bold**  title:. ')).toBe('Bold title');
        expect(cleanTitle('x'.repeat(200))).toHaveLength(140);
    });
});

describe('tick', () => {
    test('ticks only the task line, never a mention or a longer id', () => {
        const once = tickMarkdown(PLAN, 'M1.2', ' ✅');
        expect(once).not.toBeNull();
        expect(once).toContain('- [x] **M1.2 Auth** — sessions and login ✅');
        expect(once).toContain('- [ ] **M1.7 Mentions M1.2 in passing**');
        expect(tickMarkdown(once as string, 'M1.2')).toBeNull();
        expect(tickMarkdown(PLAN, 'M1')).toBeNull();
    });

    test('keeps CRLF line endings', () => {
        const crlf = '- [ ] **A-1 One**\r\n- [ ] **A-2 Two**\r\n';
        expect(tickMarkdown(crlf, 'A-2')).toBe('- [ ] **A-1 One**\r\n- [x] **A-2 Two**\r\n');
    });
});

describe('adapter', () => {
    let repo: string;
    beforeEach(() => {
        repo = mkdtempSync(join(tmpdir(), 'alakoso-md-'));
        mkdirSync(join(repo, 'docs'));
        writeFileSync(join(repo, 'docs', 'PLAN.md'), PLAN);
    });
    afterEach(() => rmSync(repo, { recursive: true, force: true }));

    test('load and markDone', async () => {
        const ctx = { repo, options: { file: 'docs/PLAN.md', id_regex: 'M\\d+\\.\\d+' } };
        expect(await markdown.load(ctx)).toHaveLength(8);
        expect(await markdown.markDone?.(ctx, { key: 'M1.3' })).toBe(true);
        expect(readFileSync(join(repo, 'docs', 'PLAN.md'), 'utf8')).toContain('- [x] M1.3 Plain task');
        expect(await markdown.markDone?.(ctx, { key: 'M1.3' })).toBe(false);
        expect(await markdown.load({ repo, options: { file: 'missing.md' } })).toEqual([]);
    });
});
