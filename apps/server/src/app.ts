/**
 * The HTTP API. JSON in and out; errors are `{ error }` with a plain message.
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
 *   GET    /api/changes                               server-sent events: "change" on any write
 */

import { existsSync, readFileSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';
import { commitConfig, getProject, listProjects, loadProject, setConfigKey, updateAgents } from '@alakoso/config';
import {
    cleanTask,
    type EventBus,
    IssueError,
    type IssuePatch,
    Issues,
    mergeTask,
    type NewIssue,
    type PipelineContext,
    Registry,
    type Run,
    Runs,
    readEvents,
    runTask,
    verifyTask,
} from '@alakoso/core';
import { type Database, ISSUE_STATUSES, type IssueStatus, writeTx } from '@alakoso/db';
import { detail as gitDetail, inventory as gitInventory } from '@alakoso/git';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { streamSSE } from 'hono/streaming';
import { authMiddleware, loadToken } from './auth';
import type { ChangeFeed } from './changes';

export interface AppOptions {
    db: Database;
    feed: ChangeFeed;
    bus?: EventBus;
    /** Runners and sources for dashboard-started actions. */
    registry?: Registry;
    /** Built dashboard (index.html + assets). Omit to serve the API only. */
    webDir?: string;
    version: string;
    /** Current access token ('' = open). Read per request. Omit to read the token file. */
    token?: () => string;
}

const bad = (message: string, status: 400 | 404 | 409 = 400) => new HTTPException(status, { message });

function statuses(value: string | undefined): IssueStatus[] | undefined {
    if (!value) return undefined;
    const list = value.split(',').filter(Boolean);
    for (const s of list) if (!(ISSUE_STATUSES as readonly string[]).includes(s)) throw bad(`unknown status: ${s}`);
    return list as IssueStatus[];
}

async function body<T>(c: { req: { json: () => Promise<unknown> } }): Promise<T> {
    try {
        return (await c.req.json()) as T;
    } catch {
        throw bad('the request body must be JSON');
    }
}

const str = (v: unknown, name: string): string | undefined => {
    if (v === undefined) return undefined;
    if (typeof v !== 'string') throw bad(`${name} must be a string`);
    return v;
};
const strList = (v: unknown, name: string): string[] | undefined => {
    if (v === undefined) return undefined;
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw bad(`${name} must be a list of strings`);
    return v as string[];
};

const RUN_FILES = new Set(['brief.md', 'verify.md', 'diff.patch', 'notes.md']);
const RUN_ACTIONS = new Set(['run', 'resume', 'verify', 'merge', 'clean']);

export function createApp(opts: AppOptions): Hono {
    const { db, feed } = opts;
    const registry = opts.registry ?? new Registry();
    const bus = opts.bus ?? registry.bus;
    const issues = new Issues(db, bus);
    const app = new Hono();
    bus.on('run.state_changed', () => feed.check(true));
    bus.on('run.finished', () => feed.check(true));
    bus.on('issue.status_changed', () => feed.check(true));
    bus.on('issue.commented', () => feed.check(true));

    // Our own writes do not change data_version for our connection: announce them.
    const wrote = <T>(value: T): T => {
        feed.check(true);
        return value;
    };
    const project = (name: string) => {
        if (!getProject(db, name)) throw bad(`unknown project: ${name}`, 404);
        return name;
    };

    app.onError((error, c) => {
        if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
        if (error instanceof IssueError) {
            return c.json({ error: error.message }, /^no issue/.test(error.message) ? 404 : 409);
        }
        console.error(error);
        return c.json({ error: 'internal error' }, 500);
    });

    app.use('*', authMiddleware(opts.token ?? loadToken));

    app.get('/api/health', (c) => c.json({ ok: true, version: opts.version }));

    app.get('/api/projects', (c) =>
        c.json(
            listProjects(db).map((p) => ({
                name: p.name,
                path: p.path,
                mode: p.mode,
                exists: existsSync(p.path),
                counts: issues.counts(p.name),
            }))
        )
    );

    app.get('/api/issues', (c) => {
        const q = c.req.query();
        if (q.project) project(q.project);
        return c.json(
            issues.list({
                project: q.project,
                status: statuses(q.status),
                label: q.label,
                assignee: q.assignee,
                text: q.q,
            })
        );
    });

    app.post('/api/projects/:project/issues', async (c) => {
        const name = project(c.req.param('project'));
        const input = await body<Record<string, unknown>>(c);
        const title = str(input.title, 'title');
        if (!title?.trim()) throw bad('title is required');
        const created = issues.create({
            project: name,
            title,
            body: str(input.body, 'body'),
            acceptance: strList(input.acceptance, 'acceptance'),
            labels: strList(input.labels, 'labels'),
            blockedBy: strList(input.blockedBy, 'blockedBy'),
            status: str(input.status, 'status') as NewIssue['status'],
            priority: input.priority === undefined ? undefined : Number(input.priority),
            assignee: str(input.assignee, 'assignee'),
            parentKey: str(input.parentKey, 'parentKey'),
        });
        return c.json(wrote(created), 201);
    });

    app.post('/api/projects/:project/issues/reorder', async (c) => {
        const name = project(c.req.param('project'));
        const { keys } = await body<{ keys?: unknown }>(c);
        const list = strList(keys, 'keys') ?? [];
        // Reuse the issues' own position values, in the new order, so other
        // columns and the plan order keep their relative places.
        writeTx(db, () => {
            const found = list.map((key) => issues.require(name, key));
            const slots = found.map((i) => i.position).sort((a, b) => a - b);
            const distinct = new Set(slots).size === slots.length;
            found.forEach((issue, index) => {
                const position = distinct ? (slots[index] as number) : (slots[0] ?? 0) + index;
                if (issue.position !== position) issues.update(name, issue.key, { position });
            });
        });
        return c.json(wrote({ ok: true }));
    });

    app.get('/api/projects/:project/issues/:key', (c) => {
        const name = project(c.req.param('project'));
        const key = c.req.param('key');
        return c.json({
            ...issues.require(name, key),
            comments: issues.comments(name, key),
            openBlockers: issues.openBlockers(name, key),
        });
    });

    app.patch('/api/projects/:project/issues/:key', async (c) => {
        const name = project(c.req.param('project'));
        const input = await body<Record<string, unknown>>(c);
        const patch: IssuePatch = {
            title: str(input.title, 'title'),
            body: str(input.body, 'body'),
            acceptance: strList(input.acceptance, 'acceptance'),
            labels: strList(input.labels, 'labels'),
            status: str(input.status, 'status') as IssueStatus | undefined,
            priority: input.priority === undefined ? undefined : Number(input.priority),
            assignee: input.assignee === null ? null : str(input.assignee, 'assignee'),
            parentKey: input.parentKey === null ? null : str(input.parentKey, 'parentKey'),
        };
        return c.json(wrote(issues.update(name, c.req.param('key'), patch)));
    });

    app.post('/api/projects/:project/issues/:key/comments', async (c) => {
        const name = project(c.req.param('project'));
        const input = await body<{ body?: unknown; author?: unknown }>(c);
        const text = str(input.body, 'body');
        if (!text?.trim()) throw bad('comment text is required');
        const author = str(input.author, 'author') || 'you';
        return c.json(wrote(issues.comment(name, c.req.param('key'), { author, body: text })), 201);
    });

    app.post('/api/projects/:project/issues/:key/blockers', async (c) => {
        const name = project(c.req.param('project'));
        const input = await body<{ key?: unknown }>(c);
        const blocker = str(input.key, 'key');
        if (!blocker) throw bad('key is required');
        return c.json(wrote(issues.addBlocker(name, c.req.param('key'), blocker)));
    });

    app.delete('/api/projects/:project/issues/:key/blockers/:other', (c) => {
        const name = project(c.req.param('project'));
        return c.json(wrote(issues.removeBlocker(name, c.req.param('key'), c.req.param('other'))));
    });

    app.get('/api/runs', (c) => {
        const q = c.req.query();
        if (q.project) project(q.project);
        const limit = q.limit === undefined ? undefined : Number(q.limit);
        if (limit !== undefined && (!Number.isInteger(limit) || limit < 1))
            throw bad('limit must be a positive integer');
        return c.json(new Runs(db).list({ project: q.project, task: q.task, limit }));
    });

    app.get('/api/runs/:id', (c) => {
        const id = Number(c.req.param('id'));
        const run = Number.isInteger(id) ? new Runs(db).get(id) : undefined;
        if (!run) throw bad(`no run ${c.req.param('id')}`, 404);
        const detail: Run & { events: ReturnType<typeof readEvents> } = {
            ...run,
            events: run.artifactDir ? readEvents(run.artifactDir, 0) : [],
        };
        return c.json(detail);
    });

    app.get('/api/runs/:id/events', (c) => {
        const id = Number(c.req.param('id'));
        const run = Number.isInteger(id) ? new Runs(db).get(id) : undefined;
        if (!run) throw bad(`no run ${c.req.param('id')}`, 404);
        const afterRaw = c.req.query('after');
        const after = afterRaw === undefined ? 0 : Number(afterRaw);
        if (!Number.isInteger(after) || after < 0) throw bad('after must be a non-negative integer');
        return c.json(run.artifactDir ? readEvents(run.artifactDir, after) : []);
    });

    app.get('/api/runs/:id/files/:name', (c) => {
        const id = Number(c.req.param('id'));
        const run = Number.isInteger(id) ? new Runs(db).get(id) : undefined;
        if (!run) throw bad(`no run ${c.req.param('id')}`, 404);
        const name = c.req.param('name');
        if (!RUN_FILES.has(name)) throw bad(`file not allowed: ${name}`, 404);
        if (!run.artifactDir) throw bad(`no ${name}`, 404);
        const path = join(run.artifactDir, name);
        if (!existsSync(path)) throw bad(`no ${name}`, 404);
        const body = readFileSync(path, 'utf8');
        return c.text(body, 200, {
            'content-type': name.endsWith('.md') ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8',
        });
    });

    app.post('/api/projects/:project/issues/:key/run', async (c) => {
        const name = project(c.req.param('project'));
        const key = c.req.param('key');
        const input = await body<Record<string, unknown>>(c);
        const action = str(input.action, 'action');
        if (!action || !RUN_ACTIONS.has(action)) {
            throw bad(`unknown action: ${action ?? ''} (use run, resume, verify, merge, clean)`);
        }
        const note = str(input.note, 'note');
        issues.require(name, key);
        const row = getProject(db, name);
        if (!row) throw bad(`unknown project: ${name}`, 404);
        const ctx: PipelineContext = {
            db,
            registry,
            project: loadProject(row.path),
            bus,
        };
        void (async () => {
            try {
                if (action === 'run') await runTask(ctx, key, { note });
                else if (action === 'resume') await runTask(ctx, key, { resume: true, note });
                else if (action === 'verify') await verifyTask(ctx, key);
                else if (action === 'merge') await mergeTask(ctx, key, { autoFix: true });
                else cleanTask(ctx, key);
            } catch (error) {
                console.error(
                    `[alakoso] ${name}/${key} ${action} failed:`,
                    error instanceof Error ? error.message : error
                );
            } finally {
                feed.check(true);
            }
        })();
        return c.json(wrote({ ok: true, action }), 202);
    });

    app.get('/api/activity', (c) => {
        const q = c.req.query();
        if (q.project) project(q.project);
        const limit = Math.min(Math.max(Number(q.limit ?? 300) || 300, 1), 1000);
        const runs = new Runs(db).list({ project: q.project, limit: 1000 });
        const tone = (run: Run): 'good' | 'bad' | 'warn' | 'info' => {
            if (['merged', 'passed'].includes(run.state)) return 'good';
            if (['failed', 'needs-human'].includes(run.state)) return 'bad';
            if (run.state === 'merging' || /conflict|integration/.test(String(run.step ?? ''))) return 'warn';
            return 'info';
        };
        const label = (run: Run): string => {
            const step = run.step ? ` · ${run.step}` : '';
            const error = run.data.error ? ` — ${String(run.data.error).split('\n')[0]?.slice(0, 200)}` : '';
            return `${run.state}${step}${error}`;
        };
        const events = runs
            .map((run) => ({
                ts: run.updatedAt,
                project: run.project,
                task: run.task,
                tone: tone(run),
                text: label(run),
            }))
            .sort((a, b) => b.ts.localeCompare(a.ts))
            .slice(0, limit);
        return c.json({ events });
    });

    app.get('/api/git', (c) => {
        const name = project(c.req.query('project') ?? '');
        const row = getProject(db, name);
        if (!row) throw bad(`unknown project: ${name}`, 404);
        try {
            return c.json({ project: name, git: gitDetail(row.path), ...gitInventory(row.path) });
        } catch {
            return c.json({ project: name, git: { branch: '', clean: true, status: [] } });
        }
    });

    app.get('/api/settings', (c) => {
        const name = project(c.req.query('project') ?? '');
        const row = getProject(db, name);
        if (!row) throw bad(`unknown project: ${name}`, 404);
        const cfg = loadProject(row.path);
        return c.json({
            project: name,
            agents: cfg.agents,
            limits: { autopilot: cfg.limits.autopilot, auto_merge: cfg.limits.auto_merge },
            fallbacks: cfg.fallbacks,
            runners: [...registry.runners.keys()],
        });
    });

    app.patch('/api/projects/:project/settings', async (c) => {
        const name = project(c.req.param('project'));
        const row = getProject(db, name);
        if (!row) throw bad(`unknown project: ${name}`, 404);
        const input = await body<Record<string, unknown>>(c);
        if (input.autopilot !== undefined) setConfigKey(row.path, 'limits.autopilot', Boolean(input.autopilot));
        if (input.auto_merge !== undefined) setConfigKey(row.path, 'limits.auto_merge', Boolean(input.auto_merge));
        if (input.fallbacks !== undefined) {
            const list = input.fallbacks as { runner?: unknown; model?: unknown }[];
            if (!Array.isArray(list)) throw bad('fallbacks must be a list');
            setConfigKey(
                row.path,
                'fallbacks',
                list.map((f) => ({
                    runner: str(f.runner, 'fallback.runner') ?? '',
                    model: str(f.model, 'fallback.model') ?? '',
                }))
            );
        }
        if (input.agents !== undefined) {
            const agents = input.agents as Record<string, { runner?: unknown; model?: unknown }>;
            const updates: Record<string, { runner?: string; model?: string }> = {};
            for (const [role, value] of Object.entries(agents)) {
                if (!value || typeof value !== 'object') throw bad('agents must be an object of roles');
                updates[role] = {
                    runner: str(value.runner, `agents.${role}.runner`),
                    model: str(value.model, `agents.${role}.model`),
                };
            }
            updateAgents(row.path, updates, [...registry.runners.keys()]);
        }
        commitConfig(row.path);
        const cfg = loadProject(row.path);
        return c.json(
            wrote({
                project: name,
                agents: cfg.agents,
                limits: { autopilot: cfg.limits.autopilot, auto_merge: cfg.limits.auto_merge },
                fallbacks: cfg.fallbacks,
                runners: [...registry.runners.keys()],
            })
        );
    });

    app.get('/api/changes', (c) =>
        streamSSE(c, async (stream) => {
            let open = true;
            const unsubscribe = feed.subscribe((version) => {
                void stream.writeSSE({ event: 'change', data: String(version) });
            });
            stream.onAbort(() => {
                open = false;
                unsubscribe();
            });
            await stream.writeSSE({ event: 'hello', data: String(feed.version) });
            // Keep the connection alive through proxies.
            while (open) {
                await stream.sleep(20_000);
                if (open) await stream.writeSSE({ event: 'ping', data: '' });
            }
        })
    );

    app.all('/api/*', (c) => c.json({ error: 'not found' }, 404));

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
    return app;
}
