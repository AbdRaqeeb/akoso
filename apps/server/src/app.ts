/**
 * The HTTP API. JSON in and out; every body is `{ message, data }`.
 *
 *   GET    /api/health
 *   GET    /api/projects                              with issue counts per status
 *   GET    /api/issues?project=&status=&label=&assignee=&q=
 *   POST   /api/projects/:project/issues              create
 *   GET    /api/projects/:project/issues/:key         with comments
 *   PATCH  /api/projects/:project/issues/:key         edit (status, priority, …)
 *   POST   /api/projects/:project/issues/reorder      { keys } in their new order
 *   POST   /api/projects/:project/issues/:key/comments
 *   POST   /api/projects/:project/issues/:key/blockers        { key }
 *   DELETE /api/projects/:project/issues/:key/blockers/:other
 *   POST   /api/projects/:project/issues/:key/run     start an action in the background
 *   GET    /api/runs?project=&task=                   runs and events
 *   GET    /api/activity /api/git /api/settings       dashboard pages
 *   GET    /api/changes                               server-sent events: "change" on any write
 */

import { join, normalize, sep } from 'node:path';
import type { EventBus, Registry } from '@akoso/core';
import { createRepositories, createServices, newEventBus, newRegistry } from '@akoso/core';
import type { Database } from '@akoso/db';
import { isAppError, logger } from '@akoso/shared';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import * as httpServices from './api';
import { authMiddleware, loadToken } from './api/middlewares';
import { type ChangeFeed, newChangeFeed } from './changes';
import { logRequestMiddleware, requestId } from './log';
import { HttpStatusCode } from './types/enums';
import type { Server } from './types/server';

export interface ApplicationOptions {
    db: Database;
    feed?: ChangeFeed;
    bus?: EventBus;
    /** Runners and sources for dashboard-started actions. */
    registry?: Registry;
    /** Built dashboard (index.html + assets). Omit to serve the API only. */
    webDir?: string;
    version: string;
    /** Current access token ('' = open). Read per request. Omit to read the token file. */
    token?: () => string;
}

function statusForCode(code: string): number {
    if (code.endsWith('/not-found')) return HttpStatusCode.NotFound;
    if (code.endsWith('/conflict')) return HttpStatusCode.Conflict;
    if (code.endsWith('/invalid')) return HttpStatusCode.BadRequest;
    if (code.endsWith('/unauthorized')) return HttpStatusCode.Unauthorized;
    return HttpStatusCode.InternalServerError;
}

/** Build the application, its router and the services it exposes. */
export function createApplication(opts: ApplicationOptions): Server {
    const db = opts.db;
    const feed = opts.feed ?? newChangeFeed(db);
    const bus = opts.bus ?? newEventBus();
    const registry = opts.registry ?? newRegistry();

    const repo = createRepositories(db);
    const services = createServices(repo, { bus });

    const app = new Hono();
    const router = new Hono();

    const server: Server = {
        app,
        router,
        db,
        repo,
        services,
        feed,
        bus,
        registry,
        webDir: opts.webDir,
        version: opts.version,
        token: opts.token,
    };

    app.onError((error, c) => {
        if (error instanceof HTTPException) {
            c.status(error.status as import('hono/utils/http-status').ContentfulStatusCode);
            return c.json({ message: error.message, data: null });
        }
        if (isAppError(error)) {
            c.status(statusForCode(error.code) as import('hono/utils/http-status').ContentfulStatusCode);
            return c.json({ message: error.message, data: null });
        }
        logger.error(error);
        c.status(500);
        return c.json({ message: 'internal error', data: null });
    });

    app.use('*', requestId());
    app.use('*', logRequestMiddleware());
    app.use('*', authMiddleware(opts.token ?? loadToken));

    httpServices.projectsHttpService(server).registerProjectRoutes(router);
    httpServices.issuesHttpService(server).registerIssueRoutes(router);
    httpServices.runsHttpService(server).registerRunRoutes(router);
    httpServices.activityHttpService(server).registerActivityRoutes(router);
    httpServices.gitHttpService(server).registerGitRoutes(router);
    httpServices.settingsHttpService(server).registerSettingsRoutes(router);
    httpServices.changesHttpService(server).registerChangesRoutes(router);

    router.get('/health', (c) => c.json({ message: 'ok', data: { ok: true, version: opts.version } }));

    app.route('/api', router);
    app.all('/api/*', (c) => c.json({ message: 'not found', data: null }, 404));

    // The dashboard: static files, and index.html for client-side routes.
    if (opts.webDir) {
        const root = normalize(opts.webDir);
        app.get('*', async (c) => {
            const rel = decodeURIComponent(new URL(c.req.url).pathname).replace(/^\/+/, '');
            const file = normalize(join(root, rel));
            if (rel && file.startsWith(root + sep) && (await Bun.file(file).exists())) {
                const cache = rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
                return new Response(Bun.file(file), { headers: { 'cache-control': cache } });
            }
            const index = Bun.file(join(root, 'index.html'));
            if (!(await index.exists())) return c.text('Dashboard not built. Run `bun run build:web`.', 503);
            return new Response(index, {
                headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' },
            });
        });
    }
    return server;
}
