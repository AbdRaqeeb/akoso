/**
 * Access token for the dashboard when other devices can reach it (ported
 * from Agent Room).
 *
 * The token lives in `<config>/ui-token` (mode 0600) or in ALAKOSO_TOKEN.
 * When a token exists every request needs it: a session cookie (set by the
 * login page), an `Authorization: Bearer` header, or a one-time `?token=`
 * link that sets the cookie and redirects. Without a token the dashboard is
 * open, which `alakoso ui` only allows on a loopback address.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { dirname, join } from 'node:path';
import { configDir } from '@alakoso/shared';
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { project } from '../../project';

export const COOKIE = project.cookieName;
const COOKIE_MAX_AGE = 60 * 60 * 24 * 90;

export const tokenFile = () => join(configDir(), project.tokenFileName);

export function loadToken(): string {
    const env = (process.env.ALAKOSO_TOKEN ?? '').trim();
    if (env) return env;
    try {
        return readFileSync(tokenFile(), 'utf8').trim();
    } catch {
        return '';
    }
}

export function newToken(): string {
    const token = randomBytes(24).toString('base64url');
    const file = tokenFile();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${token}\n`, { mode: 0o600 });
    try {
        chmodSync(file, 0o600);
    } catch {
        /* Windows: ACLs, not modes */
    }
    return token;
}

export function clearToken(): boolean {
    try {
        rmSync(tokenFile());
        return true;
    } catch {
        return false;
    }
}

export const ensureToken = () => loadToken() || newToken();

/** Derived from the token, so rotating the token signs every device out. */
export const sessionValue = (token: string) => createHmac('sha256', token).update('alakoso-session-v1').digest('hex');

export function isLoopback(host: string): boolean {
    if (host === '' || host === 'localhost') return true;
    const bare = host.replace(/^\[|\]$/g, '');
    if (isIP(bare) === 4) return bare.startsWith('127.');
    if (isIP(bare) === 6) return bare === '::1' || bare.toLowerCase().startsWith('::ffff:127.');
    return false;
}

const same = (a: string, b: string) => {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
};

export function check(token: string, given: { cookie?: string; bearer?: string; query?: string }): boolean {
    if (!token) return true;
    if (given.bearer && same(given.bearer, token)) return true;
    if (given.query && same(given.query, token)) return true;
    if (given.cookie && same(given.cookie, sessionValue(token))) return true;
    return false;
}

const safeNext = (next: string | undefined) => (next?.startsWith('/') && !next.startsWith('//') ? next : '/');
const escapeHtml = (s: string) =>
    s.replace(
        /[&<>"']/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string
    );

function loginPage(next: string, error = ''): string {
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Alákòóso · sign in</title>
<style>
  :root { color-scheme: light dark; --bg: #f7f6f3; --ink: #24262b; --muted: #5d6169; --line: #d9d8d4; --field: #fff; --accent: #3a5bc7; }
  @media (prefers-color-scheme: dark) { :root { --bg: #1b1d21; --ink: #eeede9; --muted: #a9adb5; --line: #3b3e45; --field: #23262b; --accent: #8fa6ee; } }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--bg); color: var(--ink);
    font: 15px/1.5 ui-sans-serif, -apple-system, 'Segoe UI', sans-serif; }
  form { width: min(360px, calc(100vw - 40px)); display: grid; gap: 12px; }
  h1 { font-size: 20px; margin: 0 0 4px; letter-spacing: -0.01em; }
  p { margin: 0; color: var(--muted); font-size: 14px; }
  input, button { font: inherit; font-size: 16px; padding: 11px 14px; border-radius: 10px; border: 1px solid var(--line); }
  input { background: var(--field); color: inherit; }
  button { background: var(--accent); border-color: transparent; color: var(--bg); font-weight: 600; }
  .err { color: #d0473b; }
</style></head>
<body><form method="post" action="/login">
  <h1>Alákòóso</h1>
  <p>Paste the access token. Print it on the server with <code>alakoso token</code>.</p>
  ${error ? `<p class="err">${escapeHtml(error)}</p>` : ''}
  <input name="token" type="password" autocomplete="current-password" autofocus required placeholder="Access token">
  <input type="hidden" name="next" value="${escapeHtml(next)}">
  <button type="submit">Sign in</button>
</form></body></html>`;
}

function bearer(c: Context): string {
    const header = c.req.header('authorization') ?? '';
    return header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
}

function sameOrigin(c: Context): boolean {
    // SameSite=Lax keeps the cookie off cross-site posts; this also refuses
    // cross-origin writes that carry a bearer token.
    const origin = c.req.header('origin');
    if (!origin) return true;
    const host = c.req.header('x-forwarded-host') ?? c.req.header('host') ?? '';
    try {
        return new URL(origin).host === host;
    } catch {
        return false;
    }
}

const https = (c: Context) => (c.req.header('x-forwarded-proto') ?? '').toLowerCase() === 'https';

function startSession(c: Context, token: string) {
    setCookie(c, COOKIE, sessionValue(token), {
        path: '/',
        httpOnly: true,
        sameSite: 'Lax',
        maxAge: COOKIE_MAX_AGE,
        secure: https(c),
    });
}

/** Login, logout and the gate in front of everything else. `token()` is read per request so rotation applies at once. */
export function authMiddleware(token: () => string = loadToken): MiddlewareHandler {
    return async (c, next) => {
        const method = c.req.method;
        const url = new URL(c.req.url);
        const path = url.pathname;
        if (method !== 'GET' && method !== 'HEAD' && !sameOrigin(c)) {
            return c.json({ message: 'cross-origin request refused', data: null }, 403);
        }
        const current = token();
        if (path === '/logout' && method === 'POST') {
            deleteCookie(c, COOKIE, { path: '/' });
            return c.redirect('/login', 303);
        }
        if (path === '/login') {
            if (method === 'POST') {
                const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
                const given = String(form.token ?? '').trim();
                const target = safeNext(String(form.next ?? '/'));
                if (!current) return c.redirect(target, 303);
                if (!check(current, { query: given })) {
                    await Bun.sleep(1000); // slow down guessing
                    return c.html(loginPage(target, 'That token is not right.'), 401);
                }
                startSession(c, current);
                return c.redirect(target, 303);
            }
            return c.html(loginPage(safeNext(url.searchParams.get('next') ?? '/')));
        }
        if (!current || path === '/api/health') return next();

        const link = url.searchParams.get('token');
        if (link && method === 'GET' && check(current, { query: link })) {
            url.searchParams.delete('token');
            startSession(c, current);
            c.header('cache-control', 'no-store');
            return c.redirect(url.pathname + url.search, 303);
        }
        if (check(current, { cookie: getCookie(c, COOKIE), bearer: bearer(c) })) return next();
        if (path.startsWith('/api/')) return c.json({ message: 'unauthorized', data: null }, 401);
        return c.redirect(`/login?next=${encodeURIComponent(path + url.search)}`, 303);
    };
}
