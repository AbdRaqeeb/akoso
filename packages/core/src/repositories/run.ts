/** Run rows and the costs table: SQL only. */

import { type Database, writeTx } from '@akoso/db';
import { nowIso } from '@akoso/shared';
import type { Run, RunCreate, RunHistory, RunRepository, RunStore, RunUpdate } from '../types/run';

interface RunRow {
    id: number;
    project: string;
    task: string;
    kind: string;
    agent: string | null;
    issue_id: number | null;
    created_by: string | null;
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
    kind: r.kind ?? 'task',
    agent: r.agent ?? null,
    issueId: r.issue_id,
    createdBy: r.created_by ?? null,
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
                `INSERT INTO runs (project, task, kind, agent, issue_id, created_by, state, step, branch, worktree, artifact_dir, cost_usd, data, started_at, updated_at, finished_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`
            )
            .get(
                input.project,
                input.task,
                input.kind ?? 'task',
                input.agent ?? null,
                input.issueId ?? null,
                input.createdBy ?? null,
                input.state,
                input.step ?? null,
                input.branch ?? null,
                input.worktree ?? null,
                input.artifactDir ?? null,
                input.costUsd ?? 0,
                JSON.stringify(input.data ?? {}),
                input.startedAt ?? now,
                input.updatedAt ?? input.startedAt ?? now,
                input.finishedAt ?? null
            ) as RunRow;
        return toRun(row);
    }

    function get(id: number): Run | undefined {
        const row = db.query('SELECT * FROM runs WHERE id = ?').get(id) as RunRow | null;
        return row ? toRun(row) : undefined;
    }

    function list(
        filter: {
            project?: string;
            projects?: string[];
            task?: string;
            kind?: string;
            agent?: string;
            limit?: number;
        } = {}
    ): Run[] {
        const where: string[] = [];
        const args: (string | number)[] = [];
        if (filter.project) {
            where.push('project = ?');
            args.push(filter.project);
        }
        if (filter.projects) {
            if (!filter.projects.length) return [];
            where.push(`project IN (${filter.projects.map(() => '?').join(',')})`);
            args.push(...filter.projects);
        }
        if (filter.task) {
            where.push('task = ?');
            args.push(filter.task);
        }
        if (filter.kind) {
            where.push('kind = ?');
            args.push(filter.kind);
        }
        if (filter.agent) {
            where.push('agent = ?');
            args.push(filter.agent);
        }
        const sql = `SELECT * FROM runs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`;
        return (db.query(sql).all(...args, filter.limit ?? 100) as RunRow[]).map(toRun);
    }

    function listAll(): Run[] {
        const rows = db.query('SELECT * FROM runs ORDER BY id').all() as RunRow[];
        return rows.map(toRun);
    }

    function latestPerTask(project: string): Run[] {
        const rows = db
            .query(
                `SELECT r.* FROM runs r
                 WHERE r.project = ? AND r.kind = 'task'
                   AND r.id = (
                       SELECT MAX(r2.id) FROM runs r2
                       WHERE r2.project = r.project AND r2.task = r.task AND r2.kind = 'task'
                   )
                 ORDER BY r.task`
            )
            .all(project) as RunRow[];
        return rows.map(toRun);
    }

    function activeHeartbeats(agent?: string): Run[] {
        const rows = agent
            ? (db
                  .query(
                      `SELECT * FROM runs
                       WHERE kind = 'heartbeat' AND agent = ? AND state NOT IN ('done','failed','stopped')
                       ORDER BY id`
                  )
                  .all(agent) as RunRow[])
            : (db
                  .query(
                      `SELECT * FROM runs
                       WHERE kind = 'heartbeat' AND state NOT IN ('done','failed','stopped')
                       ORDER BY id`
                  )
                  .all() as RunRow[]);
        return rows.map(toRun);
    }

    function update(id: number, patch: RunUpdate): Run {
        return writeTx(db, () => {
            const run = get(id);
            if (!run) throw new Error(`no run ${id}`);
            const data = patch.data ? { ...run.data, ...patch.data } : run.data;
            const now = nowIso();
            db.run(
                'UPDATE runs SET state = ?, step = ?, artifact_dir = ?, data = ?, updated_at = ?, finished_at = COALESCE(?, finished_at) WHERE id = ?',
                [
                    patch.state ?? run.state,
                    patch.step === undefined ? run.step : patch.step,
                    patch.artifactDir ?? run.artifactDir,
                    JSON.stringify(data),
                    now,
                    patch.finished ? now : null,
                    id,
                ]
            );
            return get(id) as Run;
        });
    }

    function updateIfState(id: number, expectedState: string, patch: RunUpdate): Run | undefined {
        return writeTx(db, () => {
            const run = get(id);
            if (!run || run.state !== expectedState) return undefined;
            const data = patch.data ? { ...run.data, ...patch.data } : run.data;
            const now = nowIso();
            const finishedAt = patch.finished === true ? now : patch.finished === false ? null : run.finishedAt;
            const result = db.run(
                'UPDATE runs SET state = ?, step = ?, data = ?, updated_at = ?, finished_at = ? WHERE id = ? AND state = ?',
                [
                    patch.state ?? run.state,
                    patch.step === undefined ? run.step : patch.step,
                    JSON.stringify(data),
                    now,
                    finishedAt,
                    id,
                    expectedState,
                ]
            );
            return result.changes ? (get(id) as Run) : undefined;
        });
    }

    function replaceHistory(id: number, input: RunHistory): Run {
        writeTx(db, () => {
            if (!get(id)) throw new Error(`no run ${id}`);
            db.run(
                'UPDATE runs SET state = ?, step = ?, data = ?, cost_usd = ?, started_at = ?, updated_at = ?, finished_at = ? WHERE id = ?',
                [
                    input.state,
                    input.step ?? null,
                    JSON.stringify(input.data ?? {}),
                    input.costUsd ?? 0,
                    input.startedAt,
                    input.updatedAt,
                    input.finishedAt ?? null,
                    id,
                ]
            );
        });
        return get(id) as Run;
    }

    return { create, get, list, listAll, latestPerTask, activeHeartbeats, update, updateIfState, replaceHistory };
}
