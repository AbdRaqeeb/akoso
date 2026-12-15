/** Run rows and the costs table: SQL only. */

import type { RunResult } from '@alakoso/adapter-sdk';
import { type Database, writeTx } from '@alakoso/db';
import { nowIso } from '@alakoso/shared';
import type { Run, RunCreate, RunRepository, RunStore, RunUpdate } from '../types/run';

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

export function newRunRepository({ DB }: RunStore): RunRepository {
    const db: Database = DB;

    function create(input: RunCreate): Run {
        const now = nowIso();
        const row = db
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

    function get(id: number): Run | undefined {
        const row = db.query('SELECT * FROM runs WHERE id = ?').get(id) as RunRow | null;
        return row ? toRun(row) : undefined;
    }

    function list(filter: { project?: string; task?: string; limit?: number } = {}): Run[] {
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
        return (db.query(sql).all(...args, filter.limit ?? 100) as RunRow[]).map(toRun);
    }

    function update(id: number, patch: RunUpdate): Run {
        return writeTx(db, () => {
            const run = get(id);
            if (!run) throw new Error(`no run ${id}`);
            const data = patch.data ? { ...run.data, ...patch.data } : run.data;
            const now = nowIso();
            db.run(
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
            return get(id) as Run;
        });
    }

    function recordCost(
        run: Pick<Run, 'id' | 'project' | 'task'>,
        entry: { agent: string; runner: string; model?: string; result: Pick<RunResult, 'usage'> }
    ): void {
        const u = entry.result.usage;
        if (!u.costUsd && !u.inputTokens && !u.outputTokens) return;
        writeTx(db, () => {
            db.run(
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
            db.run('UPDATE runs SET cost_usd = round(cost_usd + ?, 6), updated_at = ? WHERE id = ?', [
                u.costUsd,
                nowIso(),
                run.id,
            ]);
        });
    }

    return { create, get, list, update, recordCost };
}
