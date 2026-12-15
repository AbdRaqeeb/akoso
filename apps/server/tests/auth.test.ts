import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Database, openDb } from '@alakoso/db';
import type { Hono } from 'hono';
import { ChangeFeed, COOKIE, createApp, isLoopback, sessionValue } from '../src';

const TOKEN = 'secret-token-123';
let dir: string;
let db: Database;
let app: Hono;
let token = TOKEN;

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'alakoso-auth-'));
    db = openDb(join(dir, 'a.db'));
    token = TOKEN;
    app = createApp({ db, feed: new ChangeFeed(db), version: 't', token: () => token });
});
afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
});

const H = 'http://box:4500';
const sessionCookie = (res: Response) => (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

describe('dashboard access', () => {
    test('locked without a token; health stays open', async () => {
        expect((await app.request(`${H}/api/projects`)).status).toBe(401);
        expect((await app.request(`${H}/api/health`)).status).toBe(200);
        const page = await app.request(`${H}/?project=x`);
        expect(page.status).toBe(303);
        expect(page.headers.get('location')).toBe('/login?next=%2F%3Fproject%3Dx');
    });

    test('bearer header and login form', async () => {
        expect((await app.request(`${H}/api/projects`, { headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(
            200
        );
        const form = new URLSearchParams({ token: TOKEN, next: '/?issue=T-1' });
        const res = await app.request(`${H}/login`, {
            method: 'POST',
            body: form,
            headers: { host: 'box:4500', origin: H },
        });
        expect(res.status).toBe(303);
        expect(res.headers.get('location')).toBe('/?issue=T-1');
        const cookie = sessionCookie(res);
        expect(cookie).toBe(`${COOKIE}=${sessionValue(TOKEN)}`);
        expect((await app.request(`${H}/api/projects`, { headers: { cookie } })).status).toBe(200);
        // Rotating the token signs everyone out.
        token = 'rotated';
        expect((await app.request(`${H}/api/projects`, { headers: { cookie } })).status).toBe(401);
    });

    test('one-time link sets the cookie and drops the token from the URL', async () => {
        const res = await app.request(`${H}/?project=p&token=${TOKEN}`);
        expect(res.status).toBe(303);
        expect(res.headers.get('location')).toBe('/?project=p');
        expect(sessionCookie(res)).toContain(sessionValue(TOKEN));
    });

    test('refuses cross-origin writes and redirects off-site', async () => {
        const res = await app.request(`${H}/api/projects/x/issues`, {
            method: 'POST',
            headers: { authorization: `Bearer ${TOKEN}`, origin: 'http://evil.example', host: 'box:4500' },
            body: '{}',
        });
        expect(res.status).toBe(403);
        const form = new URLSearchParams({ token: TOKEN, next: '//evil.example' });
        const login = await app.request(`${H}/login`, { method: 'POST', body: form });
        expect(login.headers.get('location')).toBe('/');
    });

    test('a wrong token is refused', async () => {
        const res = await app.request(`${H}/login`, { method: 'POST', body: new URLSearchParams({ token: 'nope' }) });
        expect(res.status).toBe(401);
        expect(await res.text()).toContain('not right');
    });

    test('loopback detection', () => {
        for (const h of ['127.0.0.1', '127.0.1.1', '::1', '[::1]', 'localhost', '']) expect(isLoopback(h)).toBe(true);
        for (const h of ['0.0.0.0', '::', '192.168.1.4', '100.64.0.1', 'box.local']) expect(isLoopback(h)).toBe(false);
    });
});
