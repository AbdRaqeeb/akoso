import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runs } from '@alakoso/core';
import { type Database, openDb } from '@alakoso/db';
import { nowIso } from '@alakoso/shared';
import type { Hono } from 'hono';
import { ChangeFeed, createApp, startServer } from '../src';

let dir: string;
let dbPath: string;
let db: Database;
let feed: ChangeFeed;
let app: Hono;

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'alakoso-api-'));
    dbPath = join(dir, 'api.db');
    db = openDb(dbPath);
    const now = nowIso();
    db.run("INSERT INTO projects (name, path, created_at, updated_at) VALUES ('demo', ?, ?, ?)", [dir, now, now]);
    feed = new ChangeFeed(db, 50);
    const web = join(dir, 'web');
    mkdirSync(join(web, 'assets'), { recursive: true });
    writeFileSync(join(web, 'index.html'), '<!doctype html><div id="root"></div>');
    writeFileSync(join(web, 'assets', 'app.js'), 'console.log(1)');
    app = createApp({ db, feed, webDir: web, version: '0.0.0-test', token: () => '' });
});
afterEach(() => {
    feed.stop();
    db.close();
    rmSync(dir, { recursive: true, force: true });
});

const call = async (method: string, path: string, json?: unknown) => {
    const res = await app.request(path, {
        method,
        headers: json === undefined ? {} : { 'content-type': 'application/json' },
        body: json === undefined ? undefined : JSON.stringify(json),
    });
    return {
        status: res.status, // biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
        body: (await res.json()) as any,
    };
};

describe('issues API', () => {
    test('create, list, get, patch, comment, blockers', async () => {
        const a = await call('POST', '/api/projects/demo/issues', {
            title: 'Login',
            priority: 1,
            labels: ['api'],
            acceptance: ['works'],
        });
        expect(a.status).toBe(201);
        expect(a.body).toMatchObject({ key: 'T-1', status: 'todo', priority: 1, labels: ['api'] });
        await call('POST', '/api/projects/demo/issues', { title: 'Profile', blockedBy: ['T-1'] });

        const list = await call('GET', '/api/issues?project=demo&status=todo');
        expect(list.body.map((i: { key: string }) => i.key)).toEqual(['T-1', 'T-2']);

        const moved = await call('PATCH', '/api/projects/demo/issues/T-1', {
            status: 'in_review',
            assignee: 'verifier',
        });
        expect(moved.body).toMatchObject({ status: 'in_review', assignee: 'verifier' });

        expect(
            (await call('POST', '/api/projects/demo/issues/T-1/comments', { body: 'Looks good', author: 'me' })).status
        ).toBe(201);
        const one = await call('GET', '/api/projects/demo/issues/T-2');
        expect(one.body).toMatchObject({ blockedBy: ['T-1'], openBlockers: ['T-1'] });
        expect((await call('GET', '/api/projects/demo/issues/T-1')).body.comments[0]).toMatchObject({
            author: 'me',
            body: 'Looks good',
        });

        expect((await call('DELETE', '/api/projects/demo/issues/T-2/blockers/T-1')).body.blockedBy).toEqual([]);
        expect((await call('POST', '/api/projects/demo/issues/T-2/blockers', { key: 'T-1' })).body.blockedBy).toEqual([
            'T-1',
        ]);

        const projects = await call('GET', '/api/projects');
        expect(projects.body[0]).toMatchObject({ name: 'demo', counts: { todo: 1, in_review: 1 } });
    });

    test('reorder keeps the column order the user dropped', async () => {
        for (const title of ['A', 'B', 'C']) await call('POST', '/api/projects/demo/issues', { title });
        await call('POST', '/api/projects/demo/issues/reorder', { keys: ['T-3', 'T-1', 'T-2'] });
        const list = await call('GET', '/api/issues?project=demo');
        expect(list.body.map((i: { key: string }) => i.key)).toEqual(['T-3', 'T-1', 'T-2']);
    });

    test('clear errors with the right status codes', async () => {
        expect(await call('GET', '/api/issues?project=ghost')).toEqual({
            status: 404,
            body: { error: 'unknown project: ghost' },
        });
        expect((await call('GET', '/api/projects/demo/issues/T-404')).status).toBe(404);
        expect((await call('POST', '/api/projects/demo/issues', { title: ' ' })).status).toBe(400);
        expect((await call('POST', '/api/projects/demo/issues', { title: 'x', status: 'wip' })).status).toBe(409);
        expect((await call('GET', '/api/issues?status=nope')).status).toBe(400);
        const res = await app.request('/api/projects/demo/issues', { method: 'POST', body: 'not json' });
        expect(res.status).toBe(400);
        expect((await call('GET', '/api/nope')).status).toBe(404);
        await call('POST', '/api/projects/demo/issues', { title: 'A' });
        await call('POST', '/api/projects/demo/issues', { title: 'B', blockedBy: ['T-1'] });
        const loop = await call('POST', '/api/projects/demo/issues/T-1/blockers', { key: 'T-2' });
        expect(loop.status).toBe(409);
        expect(loop.body.error).toContain('loop');
    });
});

describe('runs API', () => {
    test('lists runs, streams events and serves allowed artifact files only', async () => {
        const artifactDir = join(dir, 'run-1');
        mkdirSync(artifactDir, { recursive: true });
        const run = new Runs(db).create({
            project: 'demo',
            task: 'T-1',
            state: 'building',
            step: 'builder round 1',
            artifactDir,
        });
        const events = [
            { ts: '2026-12-15T10:00:00+00:00', actor: 'builder', kind: 'start', text: 'first' },
            { ts: '2026-12-15T10:00:01+00:00', actor: 'builder', kind: 'log', text: 'second' },
        ];
        writeFileSync(join(artifactDir, 'events.ndjson'), `${events.map((e) => JSON.stringify(e)).join('\n')}\n`);
        writeFileSync(join(artifactDir, 'verify.md'), '# Verify\n\nVerdict: PASS\n');
        writeFileSync(join(artifactDir, 'brief.md'), '# Brief\n');
        writeFileSync(join(artifactDir, 'diff.patch'), 'diff --git a/x b/x\n');
        writeFileSync(join(artifactDir, 'notes.md'), 'notes\n');
        writeFileSync(join(artifactDir, 'secret.txt'), 'secret\n');

        const list = await call('GET', '/api/runs?project=demo&task=T-1');
        expect(list.body.map((r: { id: number }) => r.id)).toEqual([run.id]);
        expect((await call('GET', `/api/runs/${run.id}`)).body).toMatchObject({
            id: run.id,
            state: 'building',
            step: 'builder round 1',
            events,
        });
        const after = await call('GET', `/api/runs/${run.id}/events?after=1`);
        expect(after.body).toEqual([events[1]]);
        const verify = await app.request(`/api/runs/${run.id}/files/verify.md`);
        expect(verify.status).toBe(200);
        expect(await verify.text()).toContain('Verdict: PASS');
        expect((await call('GET', `/api/runs/${run.id}/files/secret.txt`)).status).toBe(404);
        expect((await call('GET', `/api/runs/${run.id}/files/..%2Fsecret.txt`)).status).toBe(404);
        expect((await call('GET', '/api/runs/999')).status).toBe(404);
        expect((await call('GET', `/api/runs/${run.id}/events?after=-1`)).status).toBe(400);
    });

    test('issue action validates the request and returns 202', async () => {
        await call('POST', '/api/projects/demo/issues', { title: 'Run me' });
        expect((await call('POST', '/api/projects/demo/issues/T-1/run', { action: 'bogus' })).status).toBe(400);
        expect((await call('POST', '/api/projects/demo/issues/T-9/run', { action: 'clean' })).status).toBe(404);
        const res = await call('POST', '/api/projects/demo/issues/T-1/run', { action: 'clean' });
        expect(res.status).toBe(202);
        expect(res.body).toEqual({ ok: true, action: 'clean' });
    });
});

describe('dashboard data pages', () => {
    test('activity, git and settings endpoints answer', async () => {
        expect((await call('GET', '/api/activity')).body).toEqual({ events: [] });
        const settings = await call('GET', '/api/settings?project=demo');
        expect(settings.body).toMatchObject({ project: 'demo', limits: { autopilot: false } });
        expect((await call('GET', '/api/settings?project=ghost')).status).toBe(404);
        expect((await call('GET', '/api/git?project=demo')).status).toBe(200);
    });
});

describe('dashboard files', () => {
    test('serves assets, falls back to index.html, refuses path escapes', async () => {
        const asset = await app.request('/assets/app.js');
        expect(asset.status).toBe(200);
        expect(asset.headers.get('cache-control')).toContain('immutable');
        const deep = await app.request('/projects/demo?issue=T-1');
        expect(await deep.text()).toContain('id="root"');
        const outside = await app.request('/..%2f..%2fapi.db');
        expect(await outside.text()).toContain('id="root"');
    });
});

describe('live changes', () => {
    test('a write from another connection reaches subscribers', async () => {
        feed.start();
        const seen: number[] = [];
        feed.subscribe((v) => seen.push(v));
        const other = openDb(dbPath);
        other.run("INSERT INTO activity (ts, kind) VALUES ('t', 'external')");
        other.close();
        for (let i = 0; i < 40 && !seen.length; i++) await Bun.sleep(25);
        expect(seen.length).toBeGreaterThan(0);
    });

    test('server-sent events over a real server', async () => {
        const server = startServer({ host: '127.0.0.1', port: 0, version: 'test', dbPath, token: () => '' });
        try {
            const res = await fetch(`${server.url}/api/changes`);
            const reader = (res.body as ReadableStream<Uint8Array>).getReader();
            const decoder = new TextDecoder();
            let text = '';
            const read = async (until: string) => {
                while (!text.includes(until)) text += decoder.decode((await reader.read()).value);
            };
            await read('event: hello');
            await fetch(`${server.url}/api/projects/demo/issues`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ title: 'From the API' }),
            });
            await read('event: change');
            expect(text).toContain('event: change');
            await reader.cancel();
        } finally {
            server.stop();
        }
    });
});
