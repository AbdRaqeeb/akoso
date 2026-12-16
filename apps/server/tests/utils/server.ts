import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AuthConfig, EmailMessage, EmailService } from '@akoso/auth';
import type { Registry, Telemetry } from '@akoso/core';
import { openDb } from '@akoso/db';
import { createApplication } from '../../src/app';
import { newChangeFeed } from '../../src/changes';

export interface TestServerOptions {
    autoSetup?: boolean;
    localBypass?: boolean;
    token?: () => string;
    baseURL?: string;
    email?: EmailService;
    config?: AuthConfig;
    registry?: Registry;
    runsRoot?: string;
    previewsRoot?: string;
    chatRoot?: string;
    telemetry?: Telemetry;
}

export const TEST_ADMIN = { name: 'Ada', email: 'ada@example.com', password: 'password123' };

/** A test app over a temp database and temp auth files, plus JSON request helpers. */
export async function newTestServer(options: TestServerOptions = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'akoso-api-'));
    const db = openDb(join(dir, 'api.db'));
    const feed = newChangeFeed(db, 50);
    const emails: EmailMessage[] = [];
    const baseURL = options.baseURL ?? 'http://127.0.0.1:4500';
    const localBypass = options.localBypass ?? true;
    const config: AuthConfig = options.config ?? {
        server: { base_url: baseURL, trusted_origins: [] },
        auth: { local_bypass: localBypass },
    };
    const email: EmailService = options.email ?? {
        send: async (message) => {
            emails.push(message);
        },
    };
    const setupCodeFile = join(dir, 'setup-code');
    const legacyTokenFile = join(dir, 'ui-token');
    const runsRoot = options.runsRoot ?? join(dir, 'runs');
    const previewsRoot = options.previewsRoot ?? join(dir, 'previews');
    const chatRoot = options.chatRoot ?? join(dir, 'chat');
    const application = createApplication({
        db,
        feed,
        registry: options.registry,
        runsRoot,
        previewsRoot,
        chatRoot,
        version: '0.0.0-test',
        token: options.token ?? (() => ''),
        config,
        telemetry: options.telemetry,
        email,
        secret: 'test-secret-at-least-32-characters-long',
        setupCodeFile,
        legacyTokenFile,
        env: {},
    });
    const { app, auth, authAdmin, access, repo } = application;

    if (options.autoSetup !== false) {
        await authAdmin.setup(TEST_ADMIN, { loopback: true });
    }

    async function call(method: string, path: string, json?: unknown, init: { headers?: Record<string, string> } = {}) {
        const headers = new Headers(init.headers);
        if (json !== undefined) headers.set('content-type', 'application/json');
        const res = await app.request(path, {
            method,
            headers,
            body: json === undefined ? undefined : JSON.stringify(json),
        });
        // biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON payloads
        const body = (await res.json().catch(() => ({}))) as { message?: string; data?: any };
        return { status: res.status, body, headers: res.headers };
    }

    async function login(emailAddress: string, password: string): Promise<string> {
        const res = await app.request(`${baseURL}/api/auth/sign-in/email`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: baseURL },
            body: JSON.stringify({ email: emailAddress, password }),
        });
        if (res.status !== 200) throw new Error(`login failed: ${res.status} ${await res.text()}`);
        const setCookie = res.headers.get('set-cookie') ?? '';
        return setCookie.split(';')[0] ?? '';
    }

    async function createUser(input: {
        name: string;
        email: string;
        password?: string;
        admin?: boolean;
        project?: { name: string; role: 'owner' | 'member' | 'viewer' };
    }): Promise<{ id: string; name: string; email: string; password: string; cookie: string }> {
        const password = input.password ?? 'password123';
        const invite = await authAdmin.createInvite({
            email: input.email,
            name: input.name,
            admin: input.admin ?? false,
        });
        const user = await authAdmin.acceptInvite({ token: invite.token, name: input.name, password });
        if (input.project) {
            const admin = authAdmin.users().find((u) => u.email === TEST_ADMIN.email);
            access.grant(input.project.name, user.id, input.project.role, admin?.id ?? null);
        }
        const cookie = await login(user.email, password);
        return { ...user, password, cookie };
    }

    return {
        dir,
        db,
        feed,
        app,
        application,
        auth,
        authAdmin,
        access,
        repo,
        emails,
        baseURL,
        setupCodeFile,
        legacyTokenFile,
        call,
        login,
        createUser,
        request: (path: string, init?: RequestInit) => app.request(path, init),
        close() {
            feed.stop();
            // Better Auth prepares statements; finalize them so Windows can
            // remove the temp database as soon as the server closes.
            db.close(true);
        },
    };
}
