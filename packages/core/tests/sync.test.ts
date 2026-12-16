import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineSource } from '@akoso/adapter-sdk';
import { type Database, openDb } from '@akoso/db';
import { nowIso } from '@akoso/shared';
import markdown from '@akoso/source-markdown';
import {
    type IssueService,
    lockOwner,
    newIssueServiceFromDb,
    newRunRepository,
    syncSource,
    writeBackDone,
} from '../src';

let dir: string;
let db: Database;
let issues: IssueService;
const plan = () => join(dir, 'docs', 'PLAN.md');
const ctx = () => ({ repo: dir, options: { file: 'docs/PLAN.md', id_regex: 'M\\d+\\.\\d+' } });
const sync = () => syncSource(db, issues, 'p', markdown, ctx());

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'akoso-sync-'));
    mkdirSync(join(dir, 'docs'));
    writeFileSync(plan(), '- [ ] **M1.1 One**\n  - Accept: works\n- [x] **M1.2 Two**\n- [ ] 🔒 **M1.3 Three**\n');
    db = openDb(join(dir, 'test.db'));
    const now = nowIso();
    db.run("INSERT INTO projects (name, path, created_at, updated_at) VALUES ('p', ?, ?, ?)", [dir, now, now]);
    issues = newIssueServiceFromDb({ DB: db });
});
afterEach(() => {
    db.close(true);
    rmSync(dir, { recursive: true, force: true });
});

const status = () => Object.fromEntries(issues.list({ project: 'p' }).map((i) => [i.key, i.status]));

test('first sync creates issues with the source state', async () => {
    const result = await sync();
    expect(result.created).toEqual(['M1.1', 'M1.2', 'M1.3']);
    expect(status()).toEqual({ 'M1.1': 'todo', 'M1.2': 'done', 'M1.3': 'blocked' });
    expect(issues.get('p', 'M1.1')).toMatchObject({
        source: 'markdown',
        acceptance: ['works'],
        sourceRef: 'docs/PLAN.md:1',
    });
    const again = await sync();
    expect(again).toMatchObject({ created: [], updated: [], moved: [] });
});

test('ticking in the plan closes the issue; edits flow through', async () => {
    await sync();
    writeFileSync(plan(), '- [x] **M1.1 One renamed**\n- [x] **M1.2 Two**\n- [ ] **M1.3 Three**\n- [ ] **M1.4 New**\n');
    const result = await sync();
    expect(result.created).toEqual(['M1.4']);
    expect(result.moved.sort()).toEqual(['M1.1 todo->done', 'M1.3 blocked->todo']);
    expect(issues.get('p', 'M1.1')?.title).toBe('One renamed');
});

test('an unchanged source never overrides the board', async () => {
    await sync();
    issues.setStatus('p', 'M1.1', 'in_review');
    issues.setStatus('p', 'M1.2', 'todo'); // reopened on the board
    await sync();
    expect(status()).toMatchObject({ 'M1.1': 'in_review', 'M1.2': 'todo' });
});

test('a task an agent is working on is not moved by a reopened box', async () => {
    writeFileSync(plan(), '- [x] **M1.1 One**\n');
    await sync();
    issues.setStatus('p', 'M1.1', 'todo');
    issues.checkout('p', 'M1.1', lockOwner('builder'));
    writeFileSync(plan(), '- [ ] **M1.1 One**\n');
    await sync();
    expect(issues.get('p', 'M1.1')?.status).toBe('in_progress');
});

test('keys used by native issues are skipped', async () => {
    issues.create({ project: 'p', key: 'M1.1', title: 'native one' });
    const result = await sync();
    expect(result.skipped).toEqual(['M1.1']);
    expect(issues.get('p', 'M1.1')?.title).toBe('native one');
});

test('write-back ticks the plan and the next sync sees no change', async () => {
    await sync();
    const done = issues.setStatus('p', 'M1.1', 'done');
    expect(await writeBackDone(db, done, markdown, ctx())).toBe(true);
    expect(readFileSync(plan(), 'utf8')).toContain('- [x] **M1.1 One**');
    const result = await sync();
    expect(result.moved).toEqual([]);
    expect(issues.get('p', 'M1.1')?.status).toBe('done');
    const native = issues.create({ project: 'p', title: 'native' });
    expect(await writeBackDone(db, native, markdown, ctx())).toBe(false);
});

test('a human reply on a waiting task is imported from a source that supports comments', async () => {
    const fake = defineSource({
        id: 'github',
        displayName: 'Fake GitHub',
        async load() {
            return [{ key: '#1', title: 'One', body: '', acceptance: [], state: 'open' as const, position: 0 }];
        },
        async loadComments() {
            return [
                { author: 'Old', body: 'Older than the question', createdAt: '2025-12-31T23:59:00.000Z' },
                { author: 'Bea', body: 'Use option B.', createdAt: '2026-01-01T00:01:00.000Z' },
            ];
        },
    });
    newRunRepository({ DB: db }).create({
        project: 'p',
        task: '#1',
        state: 'waiting',
        step: 'question',
        artifactDir: join(dir, 'run-1'),
        data: { question: 'Which option?', question_at: '2026-01-01T00:00:00.000Z' },
    });
    const first = await syncSource(db, issues, 'p', fake, { repo: dir, options: {} });
    expect(first.replies).toEqual(['#1: Bea']);
    expect(issues.comments('p', '#1').map((c) => ({ author: c.author, kind: c.authorKind, body: c.body }))).toEqual([
        { author: 'Bea', kind: 'human', body: 'Use option B.' },
    ]);
    const second = await syncSource(db, issues, 'p', fake, { repo: dir, options: {} });
    expect(second.replies).toEqual([]);
});
