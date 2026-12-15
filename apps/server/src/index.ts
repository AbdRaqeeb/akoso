import type { EventBus, Registry } from '@alakoso/core';
import { openDb } from '@alakoso/db';
import { createApp } from './app';
import { ChangeFeed } from './changes';

export { createApp } from './app';
export * from './auth';
export { ChangeFeed } from './changes';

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
    const feed = new ChangeFeed(db);
    feed.start();
    const app = createApp({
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
