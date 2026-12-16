import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '@akoso/db';
import { newAuth, newLogEmailService, resolveAuthSecret } from '../src';

let dir: string;
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'akoso-auth-pkg-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const config = {
    server: { base_url: 'https://akoso.example', trusted_origins: ['https://app.example'] },
    auth: { local_bypass: false },
};

describe('log email service', () => {
    test('logs the message and prints a readable version for the CLI', async () => {
        const logged: unknown[] = [];
        const printed: string[] = [];
        const email = newLogEmailService({
            log: {
                info: (obj) => {
                    logged.push(obj);
                },
            },
            print: (text) => printed.push(text),
        });
        const message = {
            to: 'ada@example.com',
            subject: 'Reset your password',
            html: '<p><a href="https://akoso.example/reset?token=t">Reset</a></p>',
            text: 'Reset your password: https://akoso.example/reset?token=t',
        };
        await email.send(message);
        expect(logged[0]).toMatchObject({ to: message.to, subject: message.subject, text: message.text });
        expect(printed[0]).toContain('https://akoso.example/reset?token=t');
    });
});

describe('secret', () => {
    test('uses config or env first, otherwise persists a generated secret', () => {
        const file = join(dir, 'nested', 'auth-secret');
        expect(resolveAuthSecret({ config: { auth: { secret: 'from-config' } }, env: {}, file })).toBe('from-config');
        expect(resolveAuthSecret({ env: { AKOSO_AUTH_SECRET: 'from-env' }, file })).toBe('from-env');
        const generated = resolveAuthSecret({ env: {}, file });
        expect(generated.length).toBeGreaterThanOrEqual(32);
        expect(existsSync(file)).toBe(true);
        expect(resolveAuthSecret({ env: {}, file })).toBe(generated);
    });
});

describe('newAuth', () => {
    test('builds better-auth over bun:sqlite with plugins, cookies and secure settings', async () => {
        const db = openDb(join(dir, 'auth.db'));
        try {
            const bundle = newAuth({
                db,
                config,
                secret: 'test-secret-at-least-32-characters-long',
                project: { name: 'Akoso', cookieName: 'akoso_session' },
            });
            expect(bundle.baseURL).toBe('https://akoso.example');
            expect(bundle.trustedOrigins).toEqual(['https://app.example']);
            expect(bundle.secureCookies).toBe(true);
            expect(bundle.localBypass).toBe(false);
            expect(bundle.cookieName).toBe('akoso_session');
            const user = await bundle.auth.api.signUpEmail({
                body: { email: 'ada@example.com', name: 'Ada', password: 'password123' },
            });
            expect(user.user.email).toBe('ada@example.com');
            const row = db.query('SELECT email, role FROM "user" WHERE email = ?').get('ada@example.com') as {
                email: string;
                role: string;
            };
            expect(row).toEqual({ email: 'ada@example.com', role: 'user' });
        } finally {
            db.close();
        }
    });
});
