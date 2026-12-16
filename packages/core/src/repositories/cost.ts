/** Costs SQL: one row per agent session, plus the run's running total. */

import { type Database, writeTx } from '@akoso/db';
import { nowIso } from '@akoso/shared';
import type { Cost, CostHistoryInput, CostRecordInput, CostRepository } from '../types/cost';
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

    function list(filter: { project?: string; limit?: number } = {}): Cost[] {
        const where: string[] = [];
        const args: (string | number)[] = [];
        if (filter.project) {
            where.push('project = ?');
            args.push(filter.project);
        }
        const sql = `SELECT * FROM costs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`;
        return (db.query(sql).all(...args, filter.limit ?? 100) as Row[]).map(toCost);
    }

    return { record, insertHistory, deleteForRun, list };
}
