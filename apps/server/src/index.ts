import type { EventBus, Registry } from '@alakoso/core';
import { openDb } from '@alakoso/db';
import { createApplication } from './app';
import { newChangeFeed } from './changes';

export { COOKIE, clearToken, isLoopback, loadToken, newToken, sessionValue, tokenFile } from './api/middlewares/auth';
export { createApplication } from './app';
export { type ChangeFeed, newChangeFeed } from './changes';

export interface ServeOptions {
    host: string;
    port: number;
    version: string;
    webDir?: string;
    bus?: EventBus;
    registry?: Registry;
    dbPath?: string;
    token?: () => string;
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
        webDir: opts.webDir,
        version: opts.version,
        token: opts.token,
    });
    // idleTimeout 0: server-sent event streams stay open.
    const server = Bun.serve({ hostname: opts.host, port: opts.port, fetch: app.fetch, idleTimeout: 0 });
    return {
        url: `http://${opts.host.includes(':') ? `[${opts.host}]` : opts.host}:${server.port}`,
        port: server.port,
        stop() {
            feed.stop();
            server.stop(true);
            db.close();
        },
    };
}
