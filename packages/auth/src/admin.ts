/**
 * Admin helpers over the better-auth instance: setup, invites, password
 * resets, users, API keys and session/API-key lookup. Plain factory, no classes.
 */

import { createHash, randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { type AccessService, isInstanceAdmin, newAccessRepository, newAccessService } from '@akoso/core';
import type { Database } from '@akoso/db';
import { appError, configDir, isAppError } from '@akoso/shared';
import type { AuthBundle } from './index';
import { type AuthRepository, newAuthRepository } from './repository';
import { clearSetupCode, ensureSetupCode, loadSetupCode, setupCodePath, verifySetupCode } from './setup';
import type {
    AcceptInviteInput,
    ApiKeySummary,
    AuthAdmin,
    AuthUserSummary,
    ChangePasswordInput,
    CreateApiKeyInput,
    CreatedApiKey,
    CreatedInvite,
    CreateInviteInput,
    InviteInfo,
    PasswordResetLink,
    PendingInvite,
    ResetTokenInfo,
    SetupInput,
    SetupStatus,
    UpdateProfileInput,
} from './types';

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 60 * 60 * 1000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface NewAuthAdminOptions {
    db: Database;
    bundle: AuthBundle;
    access?: AccessService;
    repo?: AuthRepository;
    /** Old dashboard token file removed when setup completes. */
    legacyTokenFile?: string;
    /** Override for tests; defaults to `<state dir>/setup-code`. */
    setupCodeFile?: string;
    now?: () => Date;
}

function normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
}

function checkEmail(email: string): string {
    const normalized = normalizeEmail(email);
    if (!EMAIL_RE.test(normalized)) throw appError('auth/invalid', `invalid email address: ${email}`);
    return normalized;
}

function checkPassword(password: string): string {
    if (typeof password !== 'string' || password.length < 8) {
        throw appError('auth/invalid', 'password must be at least 8 characters');
    }
    if (password.length > 128) throw appError('auth/invalid', 'password must be at most 128 characters');
    return password;
}

function iso(value: string | Date | null | undefined): string | null {
    if (value === null || value === undefined) return null;
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toISOString();
}

function tokenHash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
}

function errorMessage(error: unknown): string {
    if (error instanceof Error && error.message) return error.message;
    const body = (error as { body?: { message?: string } } | null)?.body;
    return body?.message || 'authentication request failed';
}

function errorCode(error: unknown): string {
    const body = (error as { body?: { code?: string } } | null)?.body;
    const code = body?.code ?? '';
    const status = (error as { statusCode?: number; status?: number | string } | null)?.statusCode;
    const numericStatus =
        status ?? (typeof error === 'object' && error ? (error as { status?: unknown }).status : undefined);
    const message = errorMessage(error).toLowerCase();
    if (code.includes('ALREADY_EXISTS') || /already exists/.test(message)) return 'auth/conflict';
    if (code.includes('INVALID_EMAIL') || code.includes('INVALID_PASSWORD') || /password|email/.test(message)) {
        return 'auth/invalid';
    }
    if (numericStatus === 409) return 'auth/conflict';
    if (numericStatus === 404) return 'auth/not-found';
    if (numericStatus === 401) return 'auth/unauthorized';
    if (numericStatus === 403) return 'auth/forbidden';
    return 'auth/invalid';
}

function asAppError(error: unknown, fallback = 'auth/invalid'): never {
    if (isAppError(error)) throw error;
    throw appError(errorCode(error) || fallback, errorMessage(error));
}

function summary(user: { id: string; name: string | null; email: string; role: string | null }): AuthUserSummary {
    return {
        id: user.id,
        name: user.name ?? '',
        email: user.email,
        role: user.role ?? 'user',
    };
}

function parseInviteValue(value: string): { email: string; name: string | null; admin: boolean } | null {
    try {
        const raw = JSON.parse(value) as { email?: unknown; name?: unknown; admin?: unknown };
        if (typeof raw.email !== 'string') return null;
        return {
            email: normalizeEmail(raw.email),
            name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : null,
            admin: Boolean(raw.admin),
        };
    } catch {
        return null;
    }
}

/** Build the admin/user/invite/key/setup helpers over an auth bundle and database. */
export function newAuthAdmin(options: NewAuthAdminOptions): AuthAdmin {
    const { db, bundle } = options;
    const auth = bundle.auth;
    const email = bundle.email;
    const baseURL = bundle.baseURL;
    const access = options.access ?? newAccessService({ access: newAccessRepository({ DB: db }) });
    const repo = options.repo ?? newAuthRepository({ db });
    const setupCodeFile = options.setupCodeFile ?? bundle.setupCodeFile ?? setupCodePath();
    const legacyTokenFile = options.legacyTokenFile ?? join(configDir(), 'ui-token');
    const now = options.now ?? (() => new Date());

    async function context() {
        return await auth.$context;
    }

    function userList(): AuthUserSummary[] {
        return access.users().map((u) => summary(u));
    }

    function findUser(emailOrId: string): AuthUserSummary | null {
        const key = emailOrId.trim();
        if (!key) return null;
        const row = access.user(key) ?? access.userByEmail(key);
        return row ? summary(row) : null;
    }

    function adminUser(): AuthUserSummary {
        const users = access.users().map((u) => summary(u));
        const admin = users.find((u) => isInstanceAdmin(u));
        if (!admin) throw appError('auth/not-found', 'no instance admin exists yet; finish setup first');
        return admin;
    }

    async function createUser(input: {
        name: string;
        email: string;
        password: string;
        admin: boolean;
    }): Promise<AuthUserSummary> {
        let result: { user: { id: string } };
        try {
            result = (await auth.api.signUpEmail({
                body: { name: input.name, email: input.email, password: input.password },
            })) as { user: { id: string } };
        } catch (error) {
            asAppError(error);
        }
        const id = result.user.id;
        if (input.admin) {
            const ctx = await context();
            try {
                await ctx.internalAdapter.updateUser(id, { role: 'admin' });
            } catch (error) {
                asAppError(error);
            }
        }
        const row = access.user(id);
        if (!row) throw appError('auth/not-found', `user ${input.email} was created but could not be read back`);
        if (input.admin) access.ensureDefaultWorkspace(row);
        return summary(row);
    }

    async function session(headers: Headers): Promise<AuthUserSummary | null> {
        try {
            const result = await auth.api.getSession({ headers });
            if (!result?.user) return null;
            const row = access.user(result.user.id);
            if (row) return summary(row);
            return {
                id: result.user.id,
                name: result.user.name ?? '',
                email: result.user.email ?? '',
                role: typeof result.user.role === 'string' ? result.user.role : 'user',
            };
        } catch {
            return null;
        }
    }

    async function verifyApiKey(key: string): Promise<AuthUserSummary | null> {
        const raw = key.trim();
        if (!raw) return null;
        try {
            const result = (await auth.api.verifyApiKey({ body: { key: raw } })) as {
                valid?: boolean;
                key?: { referenceId?: string } | null;
            };
            if (!result?.valid || !result.key?.referenceId) return null;
            const row = access.user(result.key.referenceId);
            return row ? summary(row) : null;
        } catch {
            return null;
        }
    }

    async function removeUser(emailOrId: string): Promise<boolean> {
        const target = findUser(emailOrId);
        if (!target) throw appError('auth/not-found', `no user ${emailOrId}`);
        if (isInstanceAdmin(target)) {
            const admins = userList().filter((u) => isInstanceAdmin(u));
            if (admins.length <= 1) {
                throw appError('auth/conflict', 'cannot remove the last instance admin');
            }
        }
        try {
            const ctx = await context();
            await ctx.internalAdapter.deleteUser(target.id);
        } catch (error) {
            asAppError(error);
        }
        repo.deleteApiKeysForUser(target.id);
        if (access.user(target.id)) throw appError('auth/conflict', `could not remove user ${emailOrId}`);
        return true;
    }

    async function updateProfile(userId: string, input: UpdateProfileInput): Promise<AuthUserSummary> {
        const name = typeof input.name === 'string' ? input.name.trim() : '';
        if (!name) throw appError('auth/invalid', 'name is required');
        if (name.length > 100) throw appError('auth/invalid', 'name must be at most 100 characters');
        if (!access.user(userId)) throw appError('auth/not-found', 'no such user');
        try {
            const ctx = await context();
            await ctx.internalAdapter.updateUser(userId, { name });
        } catch (error) {
            asAppError(error);
        }
        const row = access.user(userId);
        if (!row) throw appError('auth/not-found', 'no such user');
        return summary(row);
    }

    /**
     * Change your own password. The current one is always required, also over the
     * loopback bypass or an API key. Signs out every other session of this user.
     */
    async function changePassword(userId: string, input: ChangePasswordInput, headers?: Headers): Promise<void> {
        if (typeof input.currentPassword !== 'string' || !input.currentPassword) {
            throw appError('auth/invalid', 'current password is required');
        }
        const next = checkPassword(input.newPassword);
        if (next === input.currentPassword) {
            throw appError('auth/invalid', 'the new password must be different from the current one');
        }
        const ctx = await context();
        const accounts = await ctx.internalAdapter.findAccounts(userId);
        const credential = accounts.find((a) => a.providerId === 'credential' && a.password);
        if (!credential?.password) throw appError('auth/not-found', 'this user has no password to change');
        const ok = await ctx.password.verify({ hash: credential.password, password: input.currentPassword });
        if (!ok) throw appError('auth/forbidden', 'the current password is not right');
        await ctx.internalAdapter.updatePassword(userId, await ctx.password.hash(next));

        let keep: string | undefined;
        if (headers) {
            try {
                keep = (await auth.api.getSession({ headers }))?.session?.token;
            } catch {
                keep = undefined;
            }
        }
        const sessions = await ctx.internalAdapter.listSessions(userId);
        const others = sessions.map((s) => s.token).filter((t) => t !== keep);
        if (others.length) await ctx.internalAdapter.deleteSessions(others);
    }

    async function createInvite(input: CreateInviteInput): Promise<CreatedInvite> {
        const address = checkEmail(input.email);
        const name = input.name?.trim() ? input.name.trim() : null;
        const admin = Boolean(input.admin);
        if (access.userByEmail(address)) throw appError('auth/conflict', `a user with ${address} already exists`);
        const pending = pendingInvites();
        if (pending.some((invite) => invite.email === address)) {
            throw appError('auth/conflict', `an invite for ${address} is already pending`);
        }
        const token = randomBytes(24).toString('base64url');
        const createdAt = now();
        const expiresAt = new Date(createdAt.getTime() + INVITE_TTL_MS);
        const value = JSON.stringify({ email: address, name, admin });
        let ctx: Awaited<ReturnType<typeof context>>;
        try {
            ctx = await context();
            await ctx.internalAdapter.createVerificationValue({
                identifier: `invite:${tokenHash(token)}`,
                value,
                expiresAt,
            });
        } catch (error) {
            asAppError(error);
        }
        const url = `${baseURL}/invite/${token}`;
        await email.send({
            to: address,
            subject: `${bundle.appName}: you're invited`,
            html: `<p>You were invited to ${bundle.appName}.</p><p><a href="${url}">${url}</a></p>`,
            text: `You were invited to ${bundle.appName}. Set your password here:\n\n${url}`,
        });
        return {
            email: address,
            name,
            admin,
            token,
            url,
            expiresAt: expiresAt.toISOString(),
            createdAt: createdAt.toISOString(),
        };
    }

    function pendingInvites(): PendingInvite[] {
        const current = now().getTime();
        const invites: PendingInvite[] = [];
        for (const row of repo.listInviteVerifications()) {
            const expires = iso(row.expiresAt);
            if (!expires || Date.parse(expires) <= current) continue;
            const value = parseInviteValue(row.value);
            if (!value) continue;
            invites.push({
                id: row.id,
                email: value.email,
                name: value.name,
                admin: value.admin,
                expiresAt: expires,
                createdAt: iso(row.createdAt) ?? '',
            });
        }
        return invites;
    }

    async function inviteInfo(token: string): Promise<InviteInfo | null> {
        const raw = token.trim();
        if (!raw) return null;
        const ctx = await context();
        const row = await ctx.internalAdapter.findVerificationValue(`invite:${tokenHash(raw)}`);
        if (!row) return null;
        const expiresAt = iso(row.expiresAt);
        if (!expiresAt || Date.parse(expiresAt) <= now().getTime()) return null;
        const value = parseInviteValue(String(row.value));
        if (!value) return null;
        return { email: value.email, name: value.name, admin: value.admin, expiresAt };
    }

    async function acceptInvite(input: AcceptInviteInput): Promise<AuthUserSummary> {
        const token = input.token.trim();
        if (!token) throw appError('auth/invalid', 'invite token is required');
        const ctx = await context();
        const identifier = `invite:${tokenHash(token)}`;
        const found = await ctx.internalAdapter.findVerificationValue(identifier);
        if (!found) throw appError('auth/invalid', 'this invite link is invalid or has expired');
        const expiresAt = iso(found.expiresAt);
        if (!expiresAt || Date.parse(expiresAt) <= now().getTime()) {
            await ctx.internalAdapter.consumeVerificationValue(identifier);
            throw appError('auth/invalid', 'this invite link is invalid or has expired');
        }
        const value = parseInviteValue(String(found.value));
        if (!value) throw appError('auth/invalid', 'this invite link is invalid or has expired');
        if (access.userByEmail(value.email))
            throw appError('auth/conflict', `a user with ${value.email} already exists`);
        const password = checkPassword(input.password);
        const name = input.name?.trim() || value.name || value.email.split('@')[0] || value.email;
        const consumed = await ctx.internalAdapter.consumeVerificationValue(identifier);
        if (!consumed) throw appError('auth/invalid', 'this invite link is invalid or has expired');
        return await createUser({ name, email: value.email, password, admin: value.admin });
    }

    async function createPasswordResetToken(emailInput: string): Promise<PasswordResetLink> {
        const address = checkEmail(emailInput);
        const user = access.userByEmail(address);
        if (!user) throw appError('auth/not-found', `no user with email ${address}`);
        const token = randomBytes(24).toString('base64url');
        const createdAt = now();
        const expiresAt = new Date(createdAt.getTime() + RESET_TTL_MS);
        try {
            const ctx = await context();
            await ctx.internalAdapter.createVerificationValue({
                identifier: `reset-password:${token}`,
                value: user.id,
                expiresAt,
            });
        } catch (error) {
            asAppError(error);
        }
        const url = `${baseURL}/reset/${token}`;
        await email.send({
            to: address,
            subject: `${bundle.appName}: reset your password`,
            html: `<p>Reset your password using this link:</p><p><a href="${url}">${url}</a></p>`,
            text: `Reset your password using this link:\n\n${url}`,
        });
        return { email: address, token, url, expiresAt: expiresAt.toISOString() };
    }

    async function resetTokenInfo(token: string): Promise<ResetTokenInfo | null> {
        const raw = token.trim();
        if (!raw) return null;
        const ctx = await context();
        const row = await ctx.internalAdapter.findVerificationValue(`reset-password:${raw}`);
        if (!row) return null;
        const expiresAt = iso(row.expiresAt);
        if (!expiresAt || Date.parse(expiresAt) <= now().getTime()) return null;
        const user = access.user(String(row.value));
        if (!user) return null;
        return { email: user.email, name: user.name, expiresAt };
    }

    async function consumePasswordResetToken(token: string, password: string): Promise<AuthUserSummary> {
        const raw = token.trim();
        if (!raw) throw appError('auth/invalid', 'reset token is required');
        checkPassword(password);
        const info = await resetTokenInfo(raw);
        if (!info) throw appError('auth/invalid', 'this reset link is invalid or has expired');
        try {
            await auth.api.resetPassword({ body: { token: raw, newPassword: password } });
        } catch (error) {
            asAppError(error);
        }
        const row = access.userByEmail(info.email);
        if (!row) throw appError('auth/not-found', `no user with email ${info.email}`);
        return summary(row);
    }

    function setupStatus(input: { loopback: boolean }): SetupStatus {
        const needs = access.users().length === 0;
        if (needs) ensureSetupCode(setupCodeFile);
        return {
            needsSetup: needs,
            hasUsers: !needs,
            loopback: input.loopback,
            codeRequired: needs && !input.loopback,
        };
    }

    async function setup(input: SetupInput, ctxInput: { loopback: boolean }): Promise<AuthUserSummary> {
        const status = setupStatus({ loopback: ctxInput.loopback });
        if (!status.needsSetup) throw appError('setup/conflict', 'Akoso is already set up; sign in instead');
        if (!ctxInput.loopback) {
            const expected = loadSetupCode(setupCodeFile) || ensureSetupCode(setupCodeFile);
            if (!expected || !verifySetupCode(input.code, setupCodeFile)) {
                throw appError(
                    'setup/forbidden',
                    'a valid setup code is required to set up from a non-loopback address'
                );
            }
        }
        const name = input.name.trim();
        if (!name) throw appError('auth/invalid', 'name is required');
        const address = checkEmail(input.email);
        const password = checkPassword(input.password);
        const user = await createUser({ name, email: address, password, admin: true });
        clearSetupCode(setupCodeFile);
        try {
            rmSync(legacyTokenFile, { force: true });
        } catch {
            /* best effort */
        }
        return user;
    }

    async function createApiKey(input?: string | CreateApiKeyInput): Promise<CreatedApiKey> {
        const opts: CreateApiKeyInput = typeof input === 'string' ? { name: input } : (input ?? {});
        let owner: AuthUserSummary | null = null;
        if (opts.userId) owner = findUser(opts.userId);
        else if (opts.email) owner = findUser(opts.email);
        else owner = adminUser();
        if (!owner) throw appError('auth/not-found', 'no user to own the API key');
        const name = (opts.name ?? 'api key').trim() || 'api key';
        if (name.length > 32) throw appError('auth/invalid', 'API key name must be at most 32 characters');
        let created: {
            id: string;
            name?: string | null;
            key?: string;
            start?: string | null;
            prefix?: string | null;
            createdAt?: string | Date;
        };
        try {
            created = (await auth.api.createApiKey({
                body: { userId: owner.id, name },
            })) as typeof created;
        } catch (error) {
            asAppError(error);
        }
        if (!created.key) throw appError('auth/invalid', 'better-auth did not return a new API key');
        return {
            id: created.id,
            name: created.name ?? name,
            key: created.key,
            start: created.start ?? null,
            prefix: created.prefix ?? null,
            createdAt: iso(created.createdAt) ?? now().toISOString(),
        };
    }

    function listApiKeys(): ApiKeySummary[] {
        return repo.listApiKeys().map((row) => ({
            id: row.id,
            name: row.name,
            userId: row.referenceId,
            userName: row.userName,
            userEmail: row.userEmail,
            start: row.start,
            prefix: row.prefix,
            createdAt: iso(row.createdAt) ?? '',
            lastRequest: iso(row.lastRequest),
            enabled: row.enabled === null ? true : Boolean(row.enabled),
            expiresAt: iso(row.expiresAt),
        }));
    }

    async function revokeApiKey(id: string): Promise<boolean> {
        if (!repo.deleteApiKey(id)) throw appError('auth/not-found', `no API key ${id}`);
        return true;
    }

    if (access.users().length === 0) ensureSetupCode(setupCodeFile);

    return {
        session,
        verifyApiKey,
        userCount: () => access.users().length,
        needsSetup: () => access.users().length === 0,
        users: userList,
        user: (id) => {
            const row = access.user(id);
            return row ? summary(row) : null;
        },
        userByEmail: (address) => {
            const row = access.userByEmail(address);
            return row ? summary(row) : null;
        },
        removeUser,
        updateProfile,
        changePassword,
        createInvite,
        pendingInvites,
        inviteInfo,
        acceptInvite,
        createPasswordResetToken,
        resetTokenInfo,
        consumePasswordResetToken,
        setupStatus,
        setup,
        setupCodeFile,
        setupCode: () => ensureSetupCode(setupCodeFile),
        clearSetupCode: () => clearSetupCode(setupCodeFile),
        createApiKey,
        listApiKeys,
        revokeApiKey,
    };
}
