/**
 * Authentication for Akoso: better-auth over the existing bun:sqlite handle,
 * with admin, organization (workspaces) and API keys, plus the local email
 * sender. Tables come from Akoso's own migration in @akoso/db.
 */

import type { Database } from '@akoso/db';
import { apiKey } from '@better-auth/api-key';
import { type BetterAuthOptions, betterAuth } from 'better-auth';
import { admin, organization } from 'better-auth/plugins';
import { newLogEmailService } from './email';
import { resolveAuthSecret } from './secret';
import { setupCodePath } from './setup';
import type { AuthConfig, AuthProject, EmailMessage, EmailService, SocialCredentials } from './types';

export { type NewAuthAdminOptions, newAuthAdmin } from './admin';
export * from './email';
export * from './secret';
export * from './setup';
export * from './types';

export const DEFAULT_BASE_URL = 'http://127.0.0.1:4500';
export const DEFAULT_PROJECT: AuthProject = {
    name: 'Akoso',
    cookieName: 'akoso_session',
    cookiePrefix: 'akoso',
};

export interface NewAuthOptions {
    db: Database;
    config?: AuthConfig;
    email?: EmailService;
    /** App/cookie names from apps/server/src/project.ts. */
    project?: Partial<AuthProject>;
    /** Explicit secret wins over config/env/generated file. */
    secret?: string;
    /** Override for tests; defaults to `<config dir>/auth-secret`. */
    secretFile?: string;
    /** Override for tests; defaults to process.env. */
    env?: Record<string, string | undefined>;
    /** Override for tests; defaults to `<state dir>/setup-code`. */
    setupCodeFile?: string;
}

export interface AuthHandlers {
    sendResetPassword(input: { user: { email?: string | null; name?: string | null }; url: string }): Promise<void>;
    sendVerificationEmail(input: { user: { email?: string | null; name?: string | null }; url: string }): Promise<void>;
}

function socialConfig(
    credentials: SocialCredentials | undefined,
    envId: string,
    envSecret: string,
    env: Record<string, string | undefined>
): { clientId: string; clientSecret: string } | undefined {
    const clientId = (credentials?.client_id || env[envId] || '').trim();
    const clientSecret = (credentials?.client_secret || env[envSecret] || '').trim();
    if (!clientId || !clientSecret) return undefined;
    return { clientId, clientSecret };
}

function message(to: string, subject: string, heading: string, url: string): EmailMessage {
    return {
        to,
        subject,
        html: `<p>${heading}</p><p><a href="${url}">${url}</a></p>`,
        text: `${heading}\n\n${url}`,
    };
}

/** Build the better-auth instance and its helpers over Akoso's database. */
export function newAuth(options: NewAuthOptions) {
    const { db } = options;
    const config = options.config ?? {};
    const env = options.env ?? process.env;
    const project: AuthProject = { ...DEFAULT_PROJECT, ...options.project };
    const cookiePrefix = project.cookiePrefix || project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const baseURL = (config.server?.base_url || DEFAULT_BASE_URL).replace(/\/+$/, '');
    const trustedOrigins = [...new Set(config.server?.trusted_origins ?? [])];
    const secureCookies = baseURL.toLowerCase().startsWith('https://');
    const localBypass = config.auth?.local_bypass ?? true;
    const secret = options.secret ?? resolveAuthSecret({ config, env, file: options.secretFile });
    const email = options.email ?? newLogEmailService();
    const setupCodeFile = options.setupCodeFile ?? setupCodePath();

    const handlers: AuthHandlers = {
        async sendResetPassword({ user, url }) {
            const to = user.email?.trim() || '';
            if (!to) return;
            await email.send(
                message(to, `${project.name}: reset your password`, 'Reset your password using this link:', url)
            );
        },
        async sendVerificationEmail({ user, url }) {
            const to = user.email?.trim() || '';
            if (!to) return;
            await email.send(
                message(to, `${project.name}: verify your email`, 'Verify your email using this link:', url)
            );
        },
    };

    const socialProviders: NonNullable<BetterAuthOptions['socialProviders']> = {};
    const google = socialConfig(config.auth?.google, 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', env);
    if (google) socialProviders.google = google;
    const github = socialConfig(config.auth?.github, 'GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', env);
    if (github) socialProviders.github = github;

    const authOptions = {
        appName: project.name,
        baseURL,
        basePath: '/api/auth',
        secret,
        database: db,
        trustedOrigins,
        emailAndPassword: {
            enabled: true,
            requireEmailVerification: false,
            resetPasswordTokenExpiresIn: 60 * 60,
            sendResetPassword: (input) => handlers.sendResetPassword(input),
        },
        emailVerification: {
            autoSignInAfterVerification: true,
            sendVerificationEmail: (input) => handlers.sendVerificationEmail(input),
        },
        socialProviders,
        advanced: {
            cookiePrefix,
            cookies: {
                session_token: { name: project.cookieName },
            },
            useSecureCookies: secureCookies,
            crossSubDomainCookies: { enabled: false },
        },
        plugins: [admin(), organization(), apiKey({ rateLimit: { enabled: false } })],
    } satisfies BetterAuthOptions;

    const auth = betterAuth(authOptions);

    return {
        auth,
        email,
        secret,
        baseURL,
        appName: project.name,
        trustedOrigins,
        secureCookies,
        localBypass,
        cookieName: project.cookieName,
        cookiePrefix,
        setupCodeFile,
        handlers,
        handler: (request: Request) => auth.handler(request),
        api: auth.api,
    };
}

export type AuthBundle = ReturnType<typeof newAuth>;
