import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Database, openDb } from '@akoso/db';
import { nowIso } from '@akoso/shared';
import { type IssueService, lockIsStale, lockOwner, newEventBus, newIssueServiceFromDb } from '../src';

let dir: string;
let dbPath: string;
let db: Database;
let issues: IssueService;
let events: string[];

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'akoso-issues-'));
    dbPath = join(dir, 'test.db');
    db = openDb(dbPath);
    const now = nowIso();
    db.run("INSERT INTO projects (name, path, created_at, updated_at) VALUES ('p', '/p', ?, ?)", [now, now]);
    const bus = newEventBus();
    events = [];
    bus.on('issue.created', (e) => {
        events.push(`created ${e.key}`);
    });
    bus.on('issue.status_changed', (e) => {
        events.push(`${e.key} ${e.from}->${e.to}`);
    });
    bus.on('issue.commented', (e) => {
        events.push(`comment ${e.key}`);
    });
    issues = newIssueServiceFromDb({ DB: db, bus });
});
afterEach(() => {
    db.close(true);
    rmSync(dir, { recursive: true, force: true });
});

const add = (title: string, extra: Partial<Parameters<IssueService['create']>[0]> = {}) =>
    issues.create({ project: 'p', title, ...extra });

describe('create and read', () => {
    test('native keys count up per project; fields round-trip', () => {
        const a = add('First', {
            acceptance: ['works'],
            labels: ['ai', 'ai', ' web '],
            priority: 1,
            assignee: 'builder',
        });
        const b = add('Second');
        expect([a.key, b.key]).toEqual(['T-1', 'T-2']);
        expect(a).toMatchObject({
            status: 'todo',
            priority: 1,
            assignee: 'builder',
            acceptance: ['works'],
            labels: ['ai', 'web'],
            source: 'native',
        });
        expect(b.position).toBeGreaterThan(a.position);
        expect(issues.get('p', 'T-1')?.title).toBe('First');
        expect(events).toEqual(['created T-1', 'created T-2']);
    });

    test('imported keys are kept; duplicates and bad values are refused', () => {
        expect(add('Plan task', { key: 'M1.9', source: 'markdown' }).key).toBe('M1.9');
        expect(() => add('Again', { key: 'M1.9' })).toThrow('already exists');
        expect(() => add('   ')).toThrow('needs a title');
        expect(() => add('x', { status: 'wip' as never })).toThrow('unknown status');
        expect(() => add('x', { priority: 9 })).toThrow('priority');
    });

    test('list filters by status, label, assignee, text and parent', () => {
        const parent = add('Epic');
        add('Login page', { labels: ['web'], parentKey: parent.key, assignee: 'builder' });
        add('Fix 100% CPU', { status: 'backlog' });
        expect(issues.list({ project: 'p', label: 'web' }).map((i) => i.title)).toEqual(['Login page']);
        expect(issues.list({ status: 'backlog' }).map((i) => i.title)).toEqual(['Fix 100% CPU']);
        expect(issues.list({ assignee: 'builder' })).toHaveLength(1);
        expect(issues.list({ text: '100%' })).toHaveLength(1);
        expect(issues.list({ text: '_' })).toHaveLength(0);
        expect(issues.list({ parentKey: parent.key }).map((i) => i.title)).toEqual(['Login page']);
        expect(issues.counts('p')).toMatchObject({ todo: 2, backlog: 1, done: 0 });
    });
});

describe('update', () => {
    test('status changes set closed_at and emit events', () => {
        const a = add('Task');
        const done = issues.setStatus('p', a.key, 'done');
        expect(done.closedAt).not.toBeNull();
        const reopened = issues.setStatus('p', a.key, 'todo');
        expect(reopened.closedAt).toBeNull();
        expect(events).toContain('T-1 todo->done');
        expect(events).toContain('T-1 done->todo');
    });

    test('edits fields and labels; refuses parent loops', () => {
        const a = add('A');
        const b = add('B', { parentKey: a.key });
        const c = add('C', { parentKey: b.key });
        const edited = issues.update('p', a.key, { title: 'A2', labels: ['x'], assignee: null, priority: 0 });
        expect(edited).toMatchObject({ title: 'A2', labels: ['x'], priority: 0 });
        expect(() => issues.update('p', a.key, { parentKey: c.key })).toThrow('loop');
        expect(() => issues.update('p', a.key, { parentKey: a.key })).toThrow('loop');
        expect(issues.update('p', c.key, { parentKey: null }).parentKey).toBeNull();
    });
});

describe('blockers', () => {
    test('blocked issues are not ready until blockers close; loops refused', () => {
        const a = add('A');
        const b = add('B', { blockedBy: [a.key] });
        const c = add('C');
        expect(b.blockedBy).toEqual(['T-1']);
        expect(issues.ready('p').map((i) => i.key)).toEqual(['T-1', 'T-3']);
        expect(issues.openBlockers('p', b.key)).toEqual(['T-1']);
        expect(() => issues.addBlocker('p', a.key, b.key)).toThrow('loop');
        issues.addBlocker('p', c.key, b.key);
        expect(() => issues.addBlocker('p', a.key, c.key)).toThrow('loop');
        expect(() => issues.addBlocker('p', a.key, a.key)).toThrow('itself');
        issues.setStatus('p', a.key, 'cancelled');
        expect(issues.ready('p').map((i) => i.key)).toEqual(['T-2']);
        issues.removeBlocker('p', c.key, b.key);
        expect(issues.ready('p').map((i) => i.key)).toEqual(['T-2', 'T-3']);
    });

    test('ready orders by priority, then position', () => {
        add('Later');
        add('Urgent', { priority: 0 });
        add('Not todo', { status: 'backlog' });
        expect(issues.ready('p').map((i) => i.title)).toEqual(['Urgent', 'Later']);
    });
});

describe('checkout', () => {
    test('one owner at a time; stale locks are taken over; release', () => {
        const a = add('A');
        const mine = lockOwner('builder-1');
        expect(issues.checkout('p', a.key, mine)?.status).toBe('in_progress');
        expect(issues.checkout('p', a.key, 'pid:1:other', () => false)).toBeNull();
        expect(issues.ready('p')).toEqual([]);
        // A lock held by a dead process is stale.
        db.run("UPDATE issues SET locked_by = 'pid:999999999:ghost' WHERE key = ?", [a.key]);
        expect(lockIsStale('pid:999999999:ghost')).toBe(true);
        expect(lockIsStale(mine)).toBe(false);
        expect(issues.checkout('p', a.key, mine)?.lockedBy).toBe(mine);
        expect(() => issues.release('p', a.key, 'pid:1:other')).toThrow('checked out by');
        const released = issues.release('p', a.key, mine, 'in_review');
        expect(released).toMatchObject({ lockedBy: null, status: 'in_review' });
        issues.setStatus('p', a.key, 'done');
        expect(() => issues.checkout('p', a.key, mine)).toThrow('is done');
    });

    test('closing an issue clears its lock', () => {
        const a = add('A');
        issues.checkout('p', a.key, lockOwner('x'));
        expect(issues.setStatus('p', a.key, 'done').lockedBy).toBeNull();
    });

    test('claimNext respects assignee', () => {
        add('For verifier', { assignee: 'verifier' });
        add('Anyone');
        expect(issues.claimNext('p', lockOwner('b'), { assignee: 'builder' })?.title).toBe('Anyone');
        expect(issues.claimNext('p', lockOwner('b'), { assignee: 'builder' })).toBeNull();
    });

    test('processes claiming at once never get the same issue', async () => {
        for (let n = 0; n < 60; n++) add(`Task ${n}`);
        const procs = [0, 1, 2, 3].map((w) =>
            Bun.spawn(['bun', join(import.meta.dir, 'claimer.ts'), dbPath, String(w)], {
                stdout: 'pipe',
                stderr: 'pipe',
            })
        );
        const outputs = await Promise.all(procs.map((p) => new Response(p.stdout).text()));
        expect(await Promise.all(procs.map((p) => p.exited))).toEqual([0, 0, 0, 0]);
        const claimed = outputs.flatMap((o) => JSON.parse(o) as string[]);
        expect(claimed).toHaveLength(60);
        expect(new Set(claimed).size).toBe(60);
    }, 60_000);
});

describe('comments', () => {
    test('add and list; empty refused', () => {
        const a = add('A');
        issues.comment('p', a.key, { author: 'me', body: 'Use the v2 API' });
        issues.comment('p', a.key, { author: 'builder', authorKind: 'agent', body: 'Which endpoint?' });
        expect(issues.comments('p', a.key).map((c) => `${c.authorKind}:${c.body}`)).toEqual([
            'human:Use the v2 API',
            'agent:Which endpoint?',
        ]);
        expect(() => issues.comment('p', a.key, { author: 'me', body: ' ' })).toThrow('needs text');
        expect(events.filter((e) => e.startsWith('comment'))).toHaveLength(2);
    });
});
