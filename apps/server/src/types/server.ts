import type { Hono } from 'hono';
import type { createRepositories, createServices, EventBus, Registry } from '@alakoso/core';
import type { Database } from '@alakoso/db';
import type { ChangeFeed } from '../changes';

export type App = Hono;
export type Router = Hono;

export interface Server {
    app: App;
    router: Router;
    db: Database;
    repo: ReturnType<typeof createRepositories>;
    services: ReturnType<typeof createServices>;
    feed: ChangeFeed;
    bus: EventBus;
    registry: Registry;
    /** Built dashboard (index.html + assets). Omit to serve the API only. */
    webDir?: string;
    version: string;
    /** Current access token ('' = open). Read per request. */
    token?: () => string;
}
