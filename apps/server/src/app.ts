/**
 * The HTTP API. JSON in and out; every body is `{ message, data }`.
 *
 *   GET    /api/health
 *   ALL    /api/auth/*                                better-auth (login, logout, …)
 *   GET    /api/me /api/setup                         current user / first-run setup
 *   PATCH  /api/me  POST /api/me/password             your name / your password
 *   POST   /api/setup /api/logout
 *   GET    /api/projects                              visible projects with issue counts
 *   DELETE /api/projects/:project                     owner/admin remove
 *   GET    /api/projects/:project/members             project members
 *   GET    /api/projects/:project/agents              named agents synced from .akoso/agents
 *   GET    /api/projects/:project/agents/:name        one agent with its instructions
 *   PATCH  /api/projects/:project/agents/:name        { paused }
 *   POST   /api/projects/:project/agents/:name/pause
 *   POST   /api/projects/:project/agents/:name/resume
 *   POST   /api/projects/:project/agents/:name/reassign  { to }
 *   POST   /api/projects/:project/agents/:name/terminate
 *   GET    /api/skills?project=                   shared library + visible repo skills (read-only)
 *   GET    /api/routines                              across visible projects
 *   GET    /api/projects/:project/routines            scheduled/webhook routines
 *   POST   /api/projects/:project/routines            create (secret generated)
 *   GET    /api/projects/:project/routines/:id        one routine
 *   PATCH  /api/projects/:project/routines/:id        edit, enable/disable or rotate secret
 *   DELETE /api/projects/:project/routines/:id        remove
 *   POST   /api/projects/:project/routines/:id/trigger  manual trigger with optional payload
 *   POST   /hooks/routines/:id                        HMAC-signed webhook trigger (no user auth)
 *   GET    /api/issues?project=&status=&label=&assignee=&q=
 *   POST   /api/projects/:project/issues              create
 *   GET    /api/projects/:project/issues/:key         with comments
 *   PATCH  /api/projects/:project/issues/:key         edit or move (status)
 *   POST   /api/projects/:project/issues/reorder      { keys } in their new order
 *   POST   /api/projects/:project/issues/:key/comments
 *   POST   /api/projects/:project/issues/:key/blockers        { key }
 *   DELETE /api/projects/:project/issues/:key/blockers/:other
 *   POST   /api/projects/:project/issues/:key/run     start an action in the background
 *   GET    /api/projects/:project/preview             preview status and log tail
 *   POST   /api/projects/:project/preview             { action: start|stop|restart }
 *   GET    /api/projects/:project/chat                chat transcript and turn status
 *   POST   /api/projects/:project/chat                { message } starts a background turn
 *   DELETE /api/projects/:project/chat                start a new session (clears transcript)
 *   GET    /api/runs?project=&task=                   visible runs and events
 *   GET    /api/sessions /api/sessions/:id            external agent sessions (read-only)
 *   GET    /api/activity /api/git /api/settings       dashboard pages
 *   GET    /api/projects/:project/secrets             project secret names/metadata (settings)
 *   POST   /api/projects/:project/secrets             store/update a secret {name,value}
 *   PUT    /api/projects/:project/secrets[/:name]     store/update a secret
 *   DELETE /api/projects/:project/secrets/:name       remove a secret
 *   GET    /api/config/history?project=               config snapshots (project settings/admin)
 *   GET    /api/config/history/:id                    one snapshot
 *   POST   /api/config/history/:id/rollback           restore a snapshot
 *   GET    /api/plugins[/panels]                      registered plugins and dashboard panels
 *   *      /api/plugins/:id/*                         plugin routes (authenticated)
 *   GET    /api/projects/:project/template            export team template (settings, never secrets)
 *   POST   /api/projects/:project/template/import     import template (settings, never secrets)
 *   GET/POST /api/templates[/:name[/import]]          template library and import
 *   GET    /api/org?project=&portfolio=               org chart of visible agents
 *   GET    /api/search?q=&limit=&kinds=               FTS5 search across visible projects
 *   GET    /api/approvals?status=&project=&kind=      pending (or all) visible approvals
 *   GET    /api/approvals/:id                         one approval
 *   POST   /api/approvals/:id/decide                  { decision: approve|reject|revise, note? }
 *   GET    /api/costs?project=&by=&from=&to=          cost totals, breakdown, monthly series
 *   GET    /api/budgets?project=                     monthly caps with spend, percent and state
 *   POST   /api/budgets                              create or update a cap {scope,target,monthlyCapUsd}
 *   PATCH  /api/budgets/:id                          {monthlyCapUsd, enabled}
 *   DELETE /api/budgets/:id                          remove a budget
 *   POST   /api/budgets/:id/override                 request a budget override approval
 *   GET    /api/changes                               server-sent events: "change" on any write
 */

import { join, normalize, sep } from 'node:path';
import { type AuthConfig, type EmailService, newAuth, newAuthAdmin, newLogEmailService } from '@akoso/auth';
import { getProject, listProjects, loadProject, loadSettings } from '@akoso/config';
import type { EventBus, Registry } from '@akoso/core';
import {
    createRepositories,
    createServices,
    diagnoseProject,
    newChatService,
    newEventBus,
    newRegistry,
    newTelemetry,
    type Telemetry,
} from '@akoso/core';
import type { Database } from '@akoso/db';
import { dataDir, isAppError, logger } from '@akoso/shared';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import * as httpServices from './api';
import { loadToken, requireUser, tokenFile } from './api/middlewares';
import { type ChangeFeed, newChangeFeed } from './changes';
import { statusForCode } from './lib/response';
import { logRequestMiddleware, requestId } from './log';
import { mountPluginRoutes } from './plugins';
import { project as appProject } from './project';
import type { Server } from './types/server';

export interface ApplicationOptions {
    db: Database;
    feed?: ChangeFeed;
    bus?: EventBus;
    /** Runners and sources for dashboard-started actions. */
    registry?: Registry;
    /** Project run root: `<runsRoot>/<project>/<task>/<run id>`. Default `<data>/runs`. */
    runsRoot?: string;
    /** Parent folder for preview logs: `<previewsRoot>/<project>/preview.log`. Default `<data>/previews`. */
    previewsRoot?: string;
    /** Parent folder for project chat turn logs/events. Default `<data>/chat`. */
    chatRoot?: string;
    /** Built dashboard (index.html + assets). Omit to serve the API only. */
    webDir?: string;
    version: string;
    /** Current old shared access token ('' = none). Read per request. Omit to read the token file. */
    token?: () => string;
    /** Settings for auth; defaults to the user's settings file. */
    config?: AuthConfig;
    /** OTLP exporter; defaults to telemetry from settings.json (disabled when endpoint is empty). */
    telemetry?: Telemetry;
    email?: EmailService;
    secret?: string;
    secretFile?: string;
    setupCodeFile?: string;
    legacyTokenFile?: string;
    env?: Record<string, string | undefined>;
}

/** Build the application, its router and the services it exposes. */
export function createApplication(opts: ApplicationOptions): Server {
    const db = opts.db;
    const feed = opts.feed ?? newChangeFeed(db);
    const bus = opts.bus ?? newEventBus();
    const registry = opts.registry ?? newRegistry();

    const repo = createRepositories(db);
    const services = createServices(repo, {
        bus,
        registry,
        db,
        runsRoot: opts.runsRoot,
        projects: () => listProjects(db).map((p) => ({ name: p.name, path: p.path })),
        problems: (projects) => {
            const out: ReturnType<typeof diagnoseProject> = [];
            for (const name of projects) {
                const row = getProject(db, name);
                if (!row) continue;
                try {
                    const project = loadProject(row.path);
                    const runsRoot = join(opts.runsRoot ?? join(dataDir(), 'runs'), name);
                    out.push(...diagnoseProject({ db, project, runsRoot }));
                } catch (error) {
                    logger.warn({ source: '[Portfolio][Problems]', project: name, err: error });
                }
            }
            return out;
        },
    });
    const chat = newChatService({
        chat: repo.chat,
        registry,
        secrets: services.secrets,
        chatRoot: opts.chatRoot,
        onChange: () => feed.check(true),
    });
    const settings = loadSettings();
    const telemetry =
        opts.telemetry ??
        newTelemetry({
            endpoint: settings.telemetry.otlp_endpoint,
            serviceVersion: opts.version,
        });
    const config = opts.config ?? settings;
    const auth = newAuth({
        db,
        config,
        email: opts.email ?? newLogEmailService(),
        project: { name: appProject.name, cookieName: appProject.cookieName },
        secret: opts.secret,
        secretFile: opts.secretFile,
        setupCodeFile: opts.setupCodeFile,
        env: opts.env,
    });
    const authAdmin = newAuthAdmin({
        db,
        bundle: auth,
        access: services.access,
        legacyTokenFile: opts.legacyTokenFile ?? tokenFile(),
        setupCodeFile: opts.setupCodeFile ?? auth.setupCodeFile,
    });

    const app = new Hono();
    const router = new Hono();

    const server: Server = {
        app,
        router,
        db,
        repo,
        services,
        chat,
        access: services.access,
        auth,
        authAdmin,
        feed,
        bus,
        registry,
        telemetry,
        config,
        runsRoot: opts.runsRoot,
        previewsRoot: opts.previewsRoot,
        webDir: opts.webDir,
        version: opts.version,
        token: opts.token ?? loadToken,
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
    app.use(
        '*',
        requireUser({
            auth,
            authAdmin,
            access: services.access,
            token: opts.token ?? loadToken,
        })
    );

    httpServices.agentsHttpService(server).registerAgentRoutes(router);
    httpServices.authHttpService(server).registerAuthRoutes(router);
    httpServices.usersHttpService(server).registerUserRoutes(router);
    httpServices.projectsHttpService(server).registerProjectRoutes(router);
    httpServices.portfoliosHttpService(server).registerPortfolioRoutes(router);
    httpServices.orgHttpService(server).registerOrgRoutes(router);
    httpServices.searchHttpService(server).registerSearchRoutes(router);
    httpServices.membersHttpService(server).registerMemberRoutes(router);
    httpServices.modelsHttpService(server).registerModelRoutes(router);
    httpServices.goalsHttpService(server).registerGoalRoutes(router);
    httpServices.issuesHttpService(server).registerIssueRoutes(router);
    httpServices.conflictsHttpService(server).registerConflictRoutes(router);
    httpServices.problemsHttpService(server).registerProblemRoutes(router);
    httpServices.previewHttpService(server).registerPreviewRoutes(router);
    httpServices.chatHttpService(server).registerChatRoutes(router);
    httpServices.runsHttpService(server).registerRunRoutes(router);
    httpServices.sessionsHttpService(server).registerSessionRoutes(router);
    httpServices.activityHttpService(server).registerActivityRoutes(router);
    httpServices.approvalsHttpService(server).registerApprovalRoutes(router);
    httpServices.costsHttpService(server).registerCostRoutes(router);
    httpServices.budgetsHttpService(server).registerBudgetRoutes(router);
    httpServices.gitHttpService(server).registerGitRoutes(router);
    httpServices.settingsHttpService(server).registerSettingsRoutes(router);
    httpServices.secretsHttpService(server).registerSecretRoutes(router);
    httpServices.skillsHttpService(server).registerSkillRoutes(router);
    httpServices.templatesHttpService(server).registerTemplateRoutes(router);
    httpServices.configHistoryHttpService(server).registerConfigHistoryRoutes(router);
    httpServices.changesHttpService(server).registerChangesRoutes(router);
    httpServices.pluginsHttpService(server).registerPluginRoutes(router);

    const routines = httpServices.routinesHttpService(server);
    routines.registerRoutineRoutes(router);
    mountPluginRoutes(router, server);

    router.get('/health', (c) => c.json({ message: 'ok', data: { ok: true, version: opts.version } }));

    app.route('/api', router);
    app.all('/api/*', (c) => c.json({ message: 'not found', data: null }, 404));
    // Routine webhooks authenticate with an HMAC signature, not a user session.
    routines.registerWebhookRoutes(app);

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
    } else {
        for (const path of ['/login', '/setup', '/invite/*', '/reset/*']) {
            app.get(path, (c) => c.text('Dashboard not built. Run `bun run build:web`.', 503));
        }
    }
    return server;
}
