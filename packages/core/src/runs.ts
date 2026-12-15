/**
 * Runs: one row per task attempt in `runs`, its event stream in
 * `<artifactDir>/events.ndjson` (one JSON object per line, the same shape as
 * Agent Room's so the dashboard's run sheet ports unchanged), and one `costs`
 * row per agent session.
 *
 * Events stay on disk rather than in SQLite: a long build writes thousands,
 * and nothing queries them except the run sheet.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentRole, RunnerAdapter, RunnerEvent, RunResult } from '@alakoso/adapter-sdk';
import { type Database, writeTx } from '@alakoso/db';
import { nowIso } from '@alakoso/shared';
import { type HostOptions, startRun } from './runner-host';

export type EventKind = 'start' | 'say' | 'tool' | 'warn' | 'done' | 'exit' | 'log';

export interface RunEvent {
    ts: string;
    actor: string;
    kind: EventKind;
    text: string;
    detail?: unknown;
}

export interface Run {
    id: number;
    project: string;
    task: string;
    issueId: number | null;
    state: string;
    step: string | null;
    branch: string | null;
    worktree: string | null;
    artifactDir: string | null;
    costUsd: number;
    data: Record<string, unknown>;
    startedAt: string;
    updatedAt: string;
    finishedAt: string | null;
}

interface RunRow {
    id: number;
    project: string;
    task: string;
    issue_id: number | null;
    state: string;
    step: string | null;
    branch: string | null;
    worktree: string | null;
    artifact_dir: string | null;
    cost_usd: number;
    data: string;
    started_at: string;
    updated_at: string;
    finished_at: string | null;
}

const toRun = (r: RunRow): Run => ({
    id: r.id,
    project: r.project,
    task: r.task,
    issueId: r.issue_id,
    state: r.state,
    step: r.step,
    branch: r.branch,
    worktree: r.worktree,
    artifactDir: r.artifact_dir,
    costUsd: r.cost_usd,
    data: JSON.parse(r.data || '{}'),
    startedAt: r.started_at,
    updatedAt: r.updated_at,
    finishedAt: r.finished_at,
});

/** One line of event text: whitespace collapsed, at most 300 characters. */
export function eventText(text: string): string {
    const flat = text.split(/\s+/).filter(Boolean).join(' ');
    return flat.length > 300 ? `${flat.slice(0, 299)}…` : flat;
}

export class Runs {
    constructor(private db: Database) {}

    create(input: {
        project: string;
        task: string;
        issueId?: number | null;
        state: string;
        step?: string;
        branch?: string;
        worktree?: string;
        artifactDir?: string;
        data?: Record<string, unknown>;
    }): Run {
        const now = nowIso();
        const row = this.db
            .query(
                `INSERT INTO runs (project, task, issue_id, state, step, branch, worktree, artifact_dir, data, started_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`
            )
            .get(
                input.project,
                input.task,
                input.issueId ?? null,
                input.state,
                input.step ?? null,
                input.branch ?? null,
                input.worktree ?? null,
                input.artifactDir ?? null,
                JSON.stringify(input.data ?? {}),
                now,
                now
            ) as RunRow;
        return toRun(row);
    }

    get(id: number): Run | undefined {
        const row = this.db.query('SELECT * FROM runs WHERE id = ?').get(id) as RunRow | null;
        return row ? toRun(row) : undefined;
    }

    list(filter: { project?: string; task?: string; limit?: number } = {}): Run[] {
        const where: string[] = [];
        const args: (string | number)[] = [];
        if (filter.project) {
            where.push('project = ?');
            args.push(filter.project);
        }
        if (filter.task) {
            where.push('task = ?');
            args.push(filter.task);
        }
        const sql = `SELECT * FROM runs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`;
        return (this.db.query(sql).all(...args, filter.limit ?? 100) as RunRow[]).map(toRun);
    }

    /** Change state/step and merge keys into `data`. */
    update(
        id: number,
        patch: { state?: string; step?: string | null; data?: Record<string, unknown>; finished?: boolean }
    ): Run {
        return writeTx(this.db, () => {
            const run = this.get(id);
            if (!run) throw new Error(`no run ${id}`);
            const data = patch.data ? { ...run.data, ...patch.data } : run.data;
            const now = nowIso();
            this.db.run(
                'UPDATE runs SET state = ?, step = ?, data = ?, updated_at = ?, finished_at = COALESCE(?, finished_at) WHERE id = ?',
                [
                    patch.state ?? run.state,
                    patch.step === undefined ? run.step : patch.step,
                    JSON.stringify(data),
                    now,
                    patch.finished ? now : null,
                    id,
                ]
            );
            return this.get(id) as Run;
        });
    }

    /** Record one agent session's usage and add its cost to the run. */
    recordCost(
        run: Pick<Run, 'id' | 'project' | 'task'>,
        entry: { agent: string; runner: string; model?: string; result: Pick<RunResult, 'usage'> }
    ): void {
        const u = entry.result.usage;
        if (!u.costUsd && !u.inputTokens && !u.outputTokens) return;
        writeTx(this.db, () => {
            this.db.run(
                `INSERT INTO costs (ts, project, task, run_id, agent, runner, model, input_tokens, output_tokens, cache_tokens, cost_usd)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    nowIso(),
                    run.project,
                    run.task,
                    run.id,
                    entry.agent,
                    entry.runner,
                    u.model ?? entry.model ?? null,
                    u.inputTokens,
                    u.outputTokens,
                    u.cacheTokens,
                    u.costUsd,
                ]
            );
            this.db.run('UPDATE runs SET cost_usd = round(cost_usd + ?, 6), updated_at = ? WHERE id = ?', [
                u.costUsd,
                nowIso(),
                run.id,
            ]);
        });
    }
}

/** Append one event to a run's events.ndjson. */
export function appendEvent(artifactDir: string, event: Omit<RunEvent, 'ts'> & { ts?: string }): RunEvent {
    const full: RunEvent = {
        ts: event.ts ?? nowIso(),
        actor: event.actor,
        kind: event.kind,
        text: eventText(event.text),
    };
    if (event.detail !== undefined) full.detail = event.detail;
    mkdirSync(artifactDir, { recursive: true });
    appendFileSync(join(artifactDir, 'events.ndjson'), `${JSON.stringify(full)}\n`);
    return full;
}

/** Read a run's events, skipping torn or foreign lines. `after` skips that many first. */
export function readEvents(artifactDir: string, after = 0): RunEvent[] {
    const file = join(artifactDir, 'events.ndjson');
    if (!existsSync(file)) return [];
    const out: RunEvent[] = [];
    const lines = readFileSync(file, 'utf8').split('\n');
    for (const line of lines.slice(after)) {
        if (!line.trim()) continue;
        try {
            out.push(JSON.parse(line) as RunEvent);
        } catch {
            /* a line still being written */
        }
    }
    return out;
}

/** How a runner event shows in the run's event stream. Thinking and usage are not shown. */
export function toRunEvent(actor: string, event: RunnerEvent): Omit<RunEvent, 'ts'> | undefined {
    switch (event.type) {
        case 'session':
            return { actor, kind: 'start', text: `session ${event.sessionId.slice(0, 8)}` };
        case 'text':
            return event.text.trim() ? { actor, kind: 'say', text: event.text } : undefined;
        case 'tool_call':
            return { actor, kind: 'tool', text: event.summary, detail: { tool: event.name, input: event.input } };
        case 'tool_result':
            return event.isError ? { actor, kind: 'warn', text: `tool error: ${event.summary}` } : undefined;
        case 'error':
            return { actor, kind: 'warn', text: `${event.kind}: ${event.message}` };
        case 'log':
            return event.text.trim() ? { actor, kind: 'log', text: event.text } : undefined;
        default:
            return undefined;
    }
}

export interface AgentSession {
    run: Pick<Run, 'id' | 'project' | 'task'>;
    role: AgentRole;
    runner: RunnerAdapter;
    model?: string;
    prompt: string;
    cwd: string;
    artifactDir: string;
    extraDirs?: string[];
    timeoutMs: number;
    env?: Record<string, string>;
    resumeSession?: string;
    signal?: AbortSignal;
    host?: HostOptions;
    /** Every event as it is written (for live views and tests). */
    onEvent?: (event: RunEvent) => void;
}

/**
 * Run one agent session for a run: stream its events to events.ndjson, keep
 * the run's last event fresh for the dashboard, and record the cost.
 */
export async function runAgentSession(db: Database, s: AgentSession): Promise<RunResult> {
    const runs = new Runs(db);
    const actor = s.role;
    const started = Date.now();
    // A run has several sessions (builder, verifier, fixes): keep counting.
    let count = Number(runs.get(s.run.id)?.data.events_count ?? 0);
    let lastFlush = 0;
    let last = '';
    const write = (e: Omit<RunEvent, 'ts'>) => {
        const event = appendEvent(s.artifactDir, e);
        count++;
        last = `${actor}: ${event.text}`.slice(0, 300);
        s.onEvent?.(event);
        // Keep the run row's summary fresh without a write per line.
        if (Date.now() - lastFlush > 2000) {
            lastFlush = Date.now();
            runs.update(s.run.id, { data: { last_event: last, last_event_at: event.ts, events_count: count } });
        }
    };
    write({ actor, kind: 'start', text: `${s.runner.id}${s.model ? ` · ${s.model}` : ''}` });
    const handle = startRun(
        s.runner,
        {
            role: s.role,
            prompt: s.prompt,
            cwd: s.cwd,
            artifactDir: s.artifactDir,
            extraDirs: s.extraDirs ?? [],
            model: s.model,
            timeoutMs: s.timeoutMs,
            env: {
                ALAKOSO_PROJECT: s.run.project,
                ALAKOSO_TASK: s.run.task,
                ALAKOSO_RUN_ID: String(s.run.id),
                ALAKOSO_WORKTREE: s.cwd,
                ALAKOSO_RUN_DIR: s.artifactDir,
                ...s.env,
            },
            resumeSession: s.resumeSession,
            signal: s.signal,
            project: s.run.project,
            task: s.run.task,
            runId: s.run.id,
        },
        s.host
    );
    for await (const event of handle.events) {
        const shown = toRunEvent(actor, event);
        if (shown) write(shown);
    }
    const result = await handle.result;
    runs.recordCost(s.run, { agent: s.role, runner: s.runner.id, model: s.model, result });
    const seconds = Math.round((Date.now() - started) / 1000);
    const cost = result.usage.costUsd ? ` · $${result.usage.costUsd.toFixed(2)}` : '';
    write({
        actor,
        kind: result.ok ? 'done' : 'warn',
        text: result.ok ? `finished in ${seconds}s${cost}` : `failed after ${seconds}s${cost}`,
    });
    write({ actor, kind: 'exit', text: `exit ${result.exitCode}` });
    runs.update(s.run.id, {
        data: {
            last_event: last,
            events_count: count,
            [`${s.role}_runner`]: s.runner.id,
            [`${s.role}_model`]: s.model ?? '',
            [`${s.role}_session`]: result.sessionId ?? null,
            last_duration_s: seconds,
        },
    });
    return result;
}
