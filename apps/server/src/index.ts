import type { AuthConfig, EmailService } from '@akoso/auth';
import type { EventBus, Registry } from '@akoso/core';
import { openDb } from '@akoso/db';
import { createApplication } from './app';
import { newChangeFeed } from './changes';

export {
    clearSetupCode,
    ensureSetupCode,
    loadSetupCode,
    setupCodePath,
    verifySetupCode,
} from '@akoso/auth';
export { COOKIE, clearToken, isLoopback, loadToken, newToken, sessionValue, tokenFile } from './api/middlewares/auth';
export { createApplication } from './app';
export { type ChangeFeed, newChangeFeed } from './changes';
export { mountPluginRoutes } from './plugins';

export interface ServeOptions {
    host: string;
    port: number;
    version: string;
    webDir?: string;
    bus?: EventBus;
    registry?: Registry;
    runsRoot?: string;
    previewsRoot?: string;
    chatRoot?: string;
    dbPath?: string;
    token?: () => string;
    config?: AuthConfig;
    email?: EmailService;
    secret?: string;
    secretFile?: string;
    setupCodeFile?: string;
    legacyTokenFile?: string;
    env?: Record<string, string | undefined>;
}

/** Start the dashboard server. Returns a handle to stop it. */
export function startServer(opts: ServeOptions) {
    const db = openDb(opts.dbPath);
    const feed = newChangeFeed(db);
    feed.start();
    const { app } = createApplication({
        db,
        feed,
        bus: opts.bus,
        registry: opts.registry,
        runsRoot: opts.runsRoot,
        previewsRoot: opts.previewsRoot,
        chatRoot: opts.chatRoot,
        webDir: opts.webDir,
        version: opts.version,
        token: opts.token,
        config: opts.config,
        email: opts.email,
        secret: opts.secret,
        secretFile: opts.secretFile,
        setupCodeFile: opts.setupCodeFile,
        legacyTokenFile: opts.legacyTokenFile,
        env: opts.env,
    });
    // idleTimeout 0: server-sent event streams stay open.
    const server = Bun.serve({
        hostname: opts.host,
        port: opts.port,
        fetch: (request, srv) => app.fetch(request, { remoteAddress: srv.requestIP(request)?.address ?? '' }),
        idleTimeout: 0,
    });
    return {
        url: `http://${opts.host.includes(':') ? `[${opts.host}]` : opts.host}:${server.port}`,
        port: server.port,
        stop() {
            feed.stop();
            server.stop(true);
            db.close(true);
        },
    };
}
