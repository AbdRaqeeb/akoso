import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { COOKIE, isLoopback, sessionValue } from '../../src';
import { newTestServer, TEST_ADMIN } from '../utils/server';

const TOKEN = 'secret-token-123';
let server: Awaited<ReturnType<typeof newTestServer>>;
let token = TOKEN;

beforeEach(async () => {
    token = TOKEN;
    server = await newTestServer({ autoSetup: false, token: () => token, localBypass: true });
});
afterEach(() => {
    server.close();
    rmSync(server.dir, { recursive: true, force: true });
});

const H = 'http://box:4500';
const sessionCookie = (res: Response) => (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

describe('old dashboard access before setup', () => {
    test('locked without a token; health stays open; pages point at setup', async () => {
        const locked = await server.app.request(`${H}/api/projects`);
        expect(locked.status).toBe(401);
        expect(((await locked.json()) as { message?: string }).message).toContain('setup');
        expect((await server.app.request(`${H}/api/health`)).status).toBe(200);
        const page = await server.app.request(`${H}/?project=x`);
        expect(page.status).toBe(303);
        expect(page.headers.get('location')).toBe('/setup?next=%2F%3Fproject%3Dx');
    });

    test('bearer header and login form work until the admin exists', async () => {
        expect(
            (await server.app.request(`${H}/api/projects`, { headers: { authorization: `Bearer ${TOKEN}` } })).status
        ).toBe(200);
        const form = new URLSearchParams({ token: TOKEN, next: '/?issue=T-1' });
        const res = await server.app.request(`${H}/login`, {
            method: 'POST',
            body: form,
            headers: { host: 'box:4500', origin: H },
        });
        expect(res.status).toBe(303);
        expect(res.headers.get('location')).toBe('/?issue=T-1');
        const cookie = sessionCookie(res);
        expect(cookie).toBe(`${COOKIE}=${sessionValue(TOKEN)}`);
        expect((await server.app.request(`${H}/api/projects`, { headers: { cookie } })).status).toBe(200);
        token = 'rotated';
        expect((await server.app.request(`${H}/api/projects`, { headers: { cookie } })).status).toBe(401);
    });

    test('one-time link sets the cookie and drops the token from the URL', async () => {
        const res = await server.app.request(`${H}/?project=p&token=${TOKEN}`);
        expect(res.status).toBe(303);
        expect(res.headers.get('location')).toBe('/?project=p');
        expect(sessionCookie(res)).toContain(sessionValue(TOKEN));
    });

    test('refuses cross-origin writes and redirects off-site', async () => {
        const res = await server.app.request(`${H}/api/projects/x/issues`, {
            method: 'POST',
            headers: { authorization: `Bearer ${TOKEN}`, origin: 'http://evil.example', host: 'box:4500' },
            body: '{}',
        });
        expect(res.status).toBe(403);
        const form = new URLSearchParams({ token: TOKEN, next: '//evil.example' });
        const login = await server.app.request(`${H}/login`, { method: 'POST', body: form });
        expect(login.headers.get('location')).toBe('/');
    });

    test('a wrong token is refused', async () => {
        const res = await server.app.request(`${H}/login`, {
            method: 'POST',
            body: new URLSearchParams({ token: 'nope' }),
        });
        expect(res.status).toBe(401);
        expect(await res.text()).toContain('not right');
    });

    test('the old token is refused after setup with a clear message and its file is removed', async () => {
        writeFileSync(server.legacyTokenFile, `${TOKEN}\n`);
        const setup = await server.call('POST', '/api/setup', TEST_ADMIN);
        expect(setup.status).toBe(201);
        expect(existsSync(server.legacyTokenFile)).toBe(false);

        const res = await server.call('GET', '/api/projects', undefined, {
            headers: { authorization: `Bearer ${TOKEN}` },
        });
        expect(res.status).toBe(401);
        expect(res.body.message).toContain('login');
        expect(res.body.message).toContain('API key');

        const form = await server.app.request(`${H}/login`, {
            method: 'POST',
            body: new URLSearchParams({ token: TOKEN }),
            headers: { host: 'box:4500', origin: H },
        });
        expect(form.status).toBe(401);
        expect(await form.text()).toContain('old access token');
    });

    test('loopback detection', () => {
        for (const h of ['127.0.0.1', '127.0.1.1', '::1', '[::1]', 'localhost', '']) expect(isLoopback(h)).toBe(true);
        for (const h of ['0.0.0.0', '::', '192.168.1.4', '100.64.0.1', 'box.local']) expect(isLoopback(h)).toBe(false);
    });
});
