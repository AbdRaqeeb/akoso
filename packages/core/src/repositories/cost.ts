/** Costs SQL: one row per agent session, plus the run's running total and aggregates. */

import { type Database, writeTx } from '@akoso/db';
import { nowIso } from '@akoso/shared';
import type {
    Cost,
    CostAggregate,
    CostFilter,
    CostGroupBy,
    CostHistoryInput,
    CostListFilter,
    CostRecordInput,
    CostRepository,
    CostTotals,
} from '../types/cost';
import type { Run } from '../types/run';

interface Row {
    id: number;
    ts: string;
    project: string;
    task: string | null;
    run_id: number | null;
    agent: string | null;
    runner: string | null;
    model: string | null;
    input_tokens: number;
    output_tokens: number;
    cache_tokens: number;
    cost_usd: number;
}

interface AggregateRow {
    key: string | null;
    cost_usd: number;
    tokens_in: number;
    tokens_out: number;
    tokens_cached: number;
    tokens_total: number;
    runs: number;
}

interface TotalsRow {
    cost_usd: number;
    tokens_in: number;
    tokens_out: number;
    tokens_cached: number;
    tokens_total: number;
    runs: number;
}

const toCost = (r: Row): Cost => ({
    id: r.id,
    ts: r.ts,
    project: r.project,
    task: r.task,
    runId: r.run_id,
    agent: r.agent,
    runner: r.runner,
    model: r.model,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    cacheTokens: r.cache_tokens,
    costUsd: r.cost_usd,
});

const GROUP_EXPR: Record<CostGroupBy, string> = {
    agent: "COALESCE(NULLIF(TRIM(agent), ''), 'unattributed')",
    issue: "project || ':' || COALESCE(NULLIF(TRIM(task), ''), '(no issue)')",
    project: 'project',
    model: "COALESCE(NULLIF(TRIM(runner), ''), 'unknown') || '/' || COALESCE(NULLIF(TRIM(model), ''), 'default')",
    month: 'substr(ts, 1, 7)',
};

/** UTC date string `YYYY-MM-DD` plus one day, for an exclusive upper bound. */
function nextDay(date: string): string {
    const parsed = new Date(`${date}T00:00:00Z`);
    parsed.setUTCDate(parsed.getUTCDate() + 1);
    return parsed.toISOString().slice(0, 10);
}

function whereClause(filter: CostFilter): { sql: string; args: (string | number)[] } {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (filter.project) {
        where.push('project = ?');
        args.push(filter.project);
    }
    if (filter.projects) {
        if (!filter.projects.length) return { sql: 'WHERE 0', args: [] };
        where.push(`project IN (${filter.projects.map(() => '?').join(',')})`);
        args.push(...filter.projects);
    }
    if (filter.agent) {
        where.push('agent = ?');
        args.push(filter.agent);
    }
    if (filter.task) {
        where.push('task = ?');
        args.push(filter.task);
    }
    if (filter.from) {
        where.push('ts >= ?');
        args.push(filter.from);
    }
    if (filter.to) {
        where.push('ts < ?');
        args.push(nextDay(filter.to));
    }
    return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', args };
}

const toTotals = (r: TotalsRow | null | undefined): CostTotals => ({
    costUsd: Number(r?.cost_usd ?? 0),
    tokensIn: Number(r?.tokens_in ?? 0),
    tokensOut: Number(r?.tokens_out ?? 0),
    tokensCached: Number(r?.tokens_cached ?? 0),
    tokensTotal: Number(r?.tokens_total ?? 0),
    runs: Number(r?.runs ?? 0),
});

const AGG_SELECT = `
    ROUND(COALESCE(SUM(cost_usd), 0), 6) AS cost_usd,
    COALESCE(SUM(input_tokens), 0) AS tokens_in,
    COALESCE(SUM(output_tokens), 0) AS tokens_out,
    COALESCE(SUM(cache_tokens), 0) AS tokens_cached,
    COALESCE(SUM(input_tokens + output_tokens + cache_tokens), 0) AS tokens_total,
    COUNT(DISTINCT COALESCE(run_id, -id)) AS runs`;

export function newCostRepository({ DB }: { DB: Database }): CostRepository {
    const db = DB;

    function record(run: Pick<Run, 'id' | 'project' | 'task'>, entry: CostRecordInput): void {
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

    function insertHistory(input: CostHistoryInput): void {
        writeTx(db, () => {
            db.run(
                `INSERT INTO costs (ts, project, task, run_id, agent, runner, model, input_tokens, output_tokens, cache_tokens, cost_usd)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    input.ts,
                    input.project,
                    input.task ?? null,
                    input.runId ?? null,
                    input.agent ?? null,
                    input.runner ?? null,
                    input.model ?? null,
                    input.inputTokens ?? 0,
                    input.outputTokens ?? 0,
                    input.cacheTokens ?? 0,
                    input.costUsd,
                ]
            );
        });
    }

    function deleteForRun(runId: number): void {
        db.run('DELETE FROM costs WHERE run_id = ?', [runId]);
    }

    function list(filter: CostListFilter = {}): Cost[] {
        const { sql: where, args } = whereClause(filter);
        const sql = `SELECT * FROM costs ${where} ORDER BY id DESC LIMIT ?`;
        return (db.query(sql).all(...args, filter.limit ?? 100) as Row[]).map(toCost);
    }

    function summarize(filter: CostFilter | undefined, by: CostGroupBy): CostAggregate[] {
        const f = filter ?? {};
        if (f.projects && !f.projects.length) return [];
        const group = GROUP_EXPR[by];
        const { sql: where, args } = whereClause(f);
        const order = by === 'month' ? 'key ASC' : 'cost_usd DESC, key ASC';
        const rows = db
            .query(
                `SELECT ${group} AS key, ${AGG_SELECT}
                 FROM costs ${where}
                 GROUP BY key
                 ORDER BY ${order}`
            )
            .all(...args) as AggregateRow[];
        return rows.map((r) => ({
            key: r.key ?? '',
            ...toTotals(r),
        }));
    }

    function totals(filter: CostFilter = {}): CostTotals {
        if (filter.projects && !filter.projects.length) return toTotals(null);
        const { sql: where, args } = whereClause(filter);
        const row = db.query(`SELECT ${AGG_SELECT} FROM costs ${where}`).get(...args) as TotalsRow | null;
        return toTotals(row);
    }

    return { record, insertHistory, deleteForRun, list, summarize, totals };
}
