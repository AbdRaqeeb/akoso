/**
 * Request authentication and authorization context.
 *
 * - Better-auth session cookie or API key (`Authorization: Bearer`) when users exist.
 * - Local bypass on loopback when `auth.local_bypass` is on (acts as the instance admin).
 * - The old shared `ui-token` / AKOSO_TOKEN only works before the admin exists;
 *   after setup it is refused with a message to sign in or use an API key.
 * - No users means the setup flow is required; loopback is not an admin yet.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { dirname, join } from 'node:path';
import type { AuthAdmin, AuthBundle } from '@akoso/auth';
import { type AccessService, type AccessUser, isInstanceAdmin } from '@akoso/core';
import { configDir } from '@akoso/shared';
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { project } from '../../project';

export const COOKIE = project.cookieName;
const COOKIE_MAX_AGE = 60 * 60 * 24 * 90;

export const USER_KEY = 'user';
export const LEGACY_USER: AccessUser = {
    id: 'legacy-token',
    name: 'Legacy token',
    email: '',
    role: 'admin',
};

export const tokenFile = () => join(configDir(), project.tokenFileName);

export function loadToken(): string {
    const env = (process.env.AKOSO_TOKEN ?? '').trim();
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
export const sessionValue = (token: string) => createHmac('sha256', token).update('akoso-session-v1').digest('hex');

export function isLoopback(host: string): boolean {
    if (host === '' || host === 'localhost') return true;
    const bare = host.replace(/^\[|\]$/g, '');
    if (isIP(bare) === 4) return bare.startsWith('127.');
    if (isIP(bare) === 6) return bare === '::1' || bare.toLowerCase().startsWith('::ffff:127.');
    return false;
}

function hostnameOf(host: string): string {
    const trimmed = host.trim();
    if (trimmed.startsWith('[')) {
        const end = trimmed.indexOf(']');
        return end > 0 ? trimmed.slice(0, end + 1) : trimmed;
    }
    const first = trimmed.indexOf(':');
    if (first > 0 && first === trimmed.lastIndexOf(':')) return trimmed.slice(0, first);
    return trimmed;
}

/** Loopback comes from the socket when available, otherwise from the request host (tests). */
export function requestIsLoopback(c: Context): boolean {
    const env = c.env as { remoteAddress?: string } | undefined;
    if (env && typeof env.remoteAddress === 'string' && env.remoteAddress) return isLoopback(env.remoteAddress);
    const url = new URL(c.req.url);
    const host = c.req.header('x-forwarded-host') ?? c.req.header('host') ?? url.host;
    return isLoopback(hostnameOf(host)) || isLoopback(url.hostname);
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
<title>Akoso · sign in</title>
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
  <h1>Akoso</h1>
  <p>Paste the access token. Print it on the server with <code>akoso token</code>.</p>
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

function hasBearer(c: Context): boolean {
    return (c.req.header('authorization') ?? '').toLowerCase().startsWith('bearer ');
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

function isPublicApi(path: string): boolean {
    return (
        path === '/api/health' ||
        path === '/api/auth' ||
        path.startsWith('/api/auth/') ||
        path === '/api/setup' ||
        path.startsWith('/api/setup/') ||
        path.startsWith('/api/invites/') ||
        path.startsWith('/api/password-reset/') ||
        path.startsWith('/api/reset-password/') ||
        path.startsWith('/api/reset/')
    );
}

const PUBLIC_ICONS = new Set([
    '/favicon.ico',
    '/favicon-16.png',
    '/favicon-32.png',
    '/apple-touch-icon.png',
    '/icon-192.png',
    '/icon-512.png',
    '/site.webmanifest',
]);

/** The built web app's JS/CSS and icons: public, or the /setup and /invite pages render blank. */
function isStaticAsset(path: string): boolean {
    return path.startsWith('/assets/') || PUBLIC_ICONS.has(path);
}

function isPublicPage(path: string): boolean {
    return path === '/login' || path === '/setup' || path.startsWith('/invite/') || path.startsWith('/reset/');
}

const OLD_TOKEN_MESSAGE =
    'The old access token no longer works after setup. Log in on the login page with your email and password, or use an API key.';
const INVALID_API_KEY_MESSAGE =
    'invalid API key. The old access token no longer works after setup; log in on the login page or use a valid API key.';

export interface RequireUserOptions {
    auth: AuthBundle;
    authAdmin: AuthAdmin;
    access: AccessService;
    token?: () => string;
}

/** Authenticate every request and put the current user on the context. */
export function requireUser(options: RequireUserOptions): MiddlewareHandler {
    const authAdmin = options.authAdmin;
    const token = options.token ?? loadToken;

    function setUser(c: Context, user: AccessUser): void {
        c.set(USER_KEY, user);
    }

    function reject(c: Context, path: string, url: URL, message: string, status = 401): Response {
        if (path.startsWith('/api/')) return c.json({ message, data: null }, status as 401);
        return c.redirect(`/login?next=${encodeURIComponent(path + url.search)}`, 303);
    }

    function rejectOldToken(c: Context, path: string, method: string, message = OLD_TOKEN_MESSAGE): Response {
        if (method === 'POST' && path === '/login') return c.html(loginPage('/', message), 401);
        if (path.startsWith('/api/')) return c.json({ message, data: null }, 401);
        return c.redirect('/login?error=old-token', 303);
    }

    return async (c, next) => {
        const method = c.req.method;
        const url = new URL(c.req.url);
        const path = url.pathname;

        // Routine webhooks verify their own HMAC signature over the raw body;
        // they do not use user cookies, API keys or browser same-origin rules.
        if (path.startsWith('/hooks/')) return next();

        if (method !== 'GET' && method !== 'HEAD' && !path.startsWith('/api/auth/') && !sameOrigin(c)) {
            return c.json({ message: 'cross-origin request refused', data: null }, 403);
        }

        if (path === '/logout' && method === 'POST') {
            deleteCookie(c, COOKIE, { path: '/' });
            return c.redirect('/login', 303);
        }

        const hasUsers = authAdmin.userCount() > 0;
        const current = token();

        if (path === '/login') {
            if (method === 'POST') {
                const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
                const given = String(form.token ?? '').trim();
                const target = safeNext(String(form.next ?? '/'));
                if (hasUsers) return c.html(loginPage(target, OLD_TOKEN_MESSAGE), 401);
                if (!current) return c.redirect(target, 303);
                if (!check(current, { query: given })) {
                    await Bun.sleep(1000); // slow down guessing
                    return c.html(loginPage(target, 'That token is not right.'), 401);
                }
                startSession(c, current);
                return c.redirect(target, 303);
            }
            if (!hasUsers) return c.html(loginPage(safeNext(url.searchParams.get('next') ?? '/')));
            return next();
        }

        if (isPublicApi(path) || isStaticAsset(path)) return next();
        if (isPublicPage(path)) {
            if (path === '/setup' && hasUsers) return c.redirect('/', 303);
            return next();
        }

        if (!hasUsers) {
            const link = url.searchParams.get('token');
            if (current && link && method === 'GET' && check(current, { query: link })) {
                url.searchParams.delete('token');
                startSession(c, current);
                c.header('cache-control', 'no-store');
                return c.redirect(url.pathname + url.search, 303);
            }
            const accepted =
                Boolean(current) &&
                check(current, {
                    cookie: getCookie(c, COOKIE),
                    bearer: bearer(c),
                    query: link ?? undefined,
                });
            if (accepted) {
                setUser(c, LEGACY_USER);
                return next();
            }
            const presented = Boolean(bearer(c) || getCookie(c, COOKIE) || url.searchParams.get('token'));
            const message = presented ? 'unauthorized' : 'setup required: create the admin user first';
            if (path.startsWith('/api/')) return c.json({ message, data: null }, 401);
            return c.redirect(`/setup?next=${encodeURIComponent(path + url.search)}`, 303);
        }

        // Users exist: session cookie, then API key, then local bypass.
        const sessionUser = await authAdmin.session(c.req.raw.headers);
        if (sessionUser) {
            setUser(c, sessionUser);
            return next();
        }

        if (hasBearer(c)) {
            const key = bearer(c);
            if (current && key && same(key, current)) return rejectOldToken(c, path, method);
            if (key) {
                const apiKeyUser = await authAdmin.verifyApiKey(key);
                if (apiKeyUser) {
                    setUser(c, apiKeyUser);
                    return next();
                }
            }
            return reject(c, path, url, INVALID_API_KEY_MESSAGE);
        }

        const cookieToken = getCookie(c, COOKIE);
        const queryToken = url.searchParams.get('token');
        if (
            current &&
            ((cookieToken && check(current, { cookie: cookieToken })) ||
                (queryToken && check(current, { query: queryToken })))
        ) {
            return rejectOldToken(c, path, method);
        }

        if (options.auth.localBypass && requestIsLoopback(c)) {
            const users = authAdmin.users();
            const admin = users.find((u) => isInstanceAdmin(u)) ?? users[0];
            if (admin) {
                setUser(c, admin);
                return next();
            }
        }

        if (path.startsWith('/api/')) return c.json({ message: 'unauthorized', data: null }, 401);
        return c.redirect(`/login?next=${encodeURIComponent(path + url.search)}`, 303);
    };
}

/** @deprecated use requireUser; kept as an alias during the T9b transition. */
export const authMiddleware = requireUser;
