import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '@akoso/db';
import { newAuth, newAuthAdmin, newLogEmailService, resolveAuthSecret } from '../src';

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
            db.close(true);
        }
    });
});

describe('admin helpers', () => {
    async function setupBundle() {
        const db = openDb(join(dir, 'admin.db'));
        const emails: unknown[] = [];
        const email = {
            send: async (message: unknown) => {
                emails.push(message);
            },
        };
        const setupCodeFile = join(dir, 'setup-code');
        const legacyTokenFile = join(dir, 'ui-token');
        const bundle = newAuth({
            db,
            config: { server: { base_url: 'http://127.0.0.1:4500' }, auth: { local_bypass: false } },
            secret: 'test-secret-at-least-32-characters-long',
            setupCodeFile,
            email,
        });
        const admin = newAuthAdmin({ db, bundle, setupCodeFile, legacyTokenFile });
        return { db, emails, setupCodeFile, legacyTokenFile, bundle, admin };
    }

    test('setup code is required off loopback, works once and removes the old token file', async () => {
        const { db, setupCodeFile, legacyTokenFile, admin } = await setupBundle();
        try {
            expect(admin.needsSetup()).toBe(true);
            expect(existsSync(setupCodeFile)).toBe(true);
            writeFileSync(legacyTokenFile, 'old');
            await expect(
                admin.setup({ name: 'Ada', email: 'ada@example.com', password: 'password123' }, { loopback: false })
            ).rejects.toThrow(/setup code/);
            const code = admin.setupCode();
            const user = await admin.setup(
                { name: 'Ada', email: 'Ada@Example.com', password: 'password123', code },
                { loopback: false }
            );
            expect(user).toMatchObject({ email: 'ada@example.com', role: 'admin' });
            expect(existsSync(setupCodeFile)).toBe(false);
            expect(existsSync(legacyTokenFile)).toBe(false);
            await expect(
                admin.setup({ name: 'Again', email: 'x@example.com', password: 'password123' }, { loopback: true })
            ).rejects.toThrow(/already set up/);
        } finally {
            db.close(true);
        }
    });

    test('invite, accept, reset, remove and API keys', async () => {
        const { db, emails, admin } = await setupBundle();
        try {
            await admin.setup({ name: 'Ada', email: 'ada@example.com', password: 'password123' }, { loopback: true });
            const invite = await admin.createInvite({ email: 'New@Example.com', name: 'New' });
            expect(invite.url).toContain(invite.token);
            expect(admin.pendingInvites().map((i) => i.email)).toEqual(['new@example.com']);
            expect((await admin.inviteInfo(invite.token))?.email).toBe('new@example.com');
            const user = await admin.acceptInvite({
                token: invite.token,
                name: 'New Person',
                password: 'password123',
            });
            expect(user).toMatchObject({ name: 'New Person', email: 'new@example.com', role: 'user' });
            await expect(
                admin.acceptInvite({ token: invite.token, name: 'Again', password: 'password123' })
            ).rejects.toThrow(/invalid or has expired/);
            expect(admin.pendingInvites()).toEqual([]);

            const reset = await admin.createPasswordResetToken('new@example.com');
            expect((await admin.resetTokenInfo(reset.token))?.email).toBe('new@example.com');
            await admin.consumePasswordResetToken(reset.token, 'newpassword123');
            await expect(admin.consumePasswordResetToken(reset.token, 'anotherpassword')).rejects.toThrow();
            expect(emails.length).toBeGreaterThanOrEqual(2);

            const key = await admin.createApiKey('laptop');
            expect(key.key.length).toBeGreaterThan(20);
            expect((await admin.verifyApiKey(key.key))?.email).toBe('ada@example.com');
            expect(admin.listApiKeys().map((k) => k.id)).toEqual([key.id]);
            expect(await admin.verifyApiKey('nope')).toBeNull();
            await admin.revokeApiKey(key.id);
            expect(admin.listApiKeys()).toEqual([]);

            expect(await admin.removeUser('new@example.com')).toBe(true);
            expect(admin.userByEmail('new@example.com')).toBeNull();
        } finally {
            db.close(true);
        }
    });
});
