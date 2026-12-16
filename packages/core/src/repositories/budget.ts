/** Budget SQL: monthly caps per scope and target, with per-period notice markers. */

import { appError, nowIso } from '@akoso/shared';
import type {
    Budget,
    BudgetFilter,
    BudgetPatch,
    BudgetRepository,
    BudgetScope,
    BudgetStore,
    NewBudget,
} from '../types/budget';

interface BudgetRow {
    id: number;
    scope: BudgetScope;
    target: string;
    monthly_cap_usd: number;
    enabled: number;
    warned_period: string | null;
    exceeded_period: string | null;
    created_by: string | null;
    updated_by: string | null;
    created_at: string;
    updated_at: string;
}

const toBudget = (row: BudgetRow): Budget => ({
    id: row.id,
    scope: row.scope,
    target: row.target,
    monthlyCapUsd: row.monthly_cap_usd,
    enabled: Boolean(row.enabled),
    warnedPeriod: row.warned_period,
    exceededPeriod: row.exceeded_period,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
});

export function newBudgetRepository({ DB }: BudgetStore): BudgetRepository {
    const db = DB;

    function get(id: number): Budget | null {
        const row = db.query('SELECT * FROM budgets WHERE id = ?').get(id) as BudgetRow | null;
        return row ? toBudget(row) : null;
    }

    function require(id: number): Budget {
        const budget = get(id);
        if (!budget) throw appError('budget/not-found', `no budget ${id}`);
        return budget;
    }

    function getByScopeTarget(scope: BudgetScope, target: string): Budget | null {
        const row = db
            .query('SELECT * FROM budgets WHERE scope = ? AND target = ?')
            .get(scope, target) as BudgetRow | null;
        return row ? toBudget(row) : null;
    }

    function list(filter: BudgetFilter = {}): Budget[] {
        const where: string[] = [];
        const args: string[] = [];
        if (filter.scope) {
            where.push('scope = ?');
            args.push(filter.scope);
        }
        const sql = `SELECT * FROM budgets ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY scope, target`;
        return (db.query(sql).all(...args) as BudgetRow[]).map(toBudget);
    }

    function create(input: NewBudget): Budget {
        const now = nowIso();
        const row = db
            .query(
                `INSERT INTO budgets (scope, target, monthly_cap_usd, enabled, created_by, updated_by, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`
            )
            .get(
                input.scope,
                input.target,
                input.monthlyCapUsd,
                input.enabled === false ? 0 : 1,
                input.createdBy ?? null,
                input.createdBy ?? null,
                now,
                now
            ) as BudgetRow;
        return toBudget(row);
    }

    function update(id: number, patch: BudgetPatch & { updatedBy?: string | null }): Budget {
        const before = require(id);
        const sets = ['updated_at = ?'];
        const args: (string | number | null)[] = [nowIso()];
        if (patch.monthlyCapUsd !== undefined) {
            sets.push('monthly_cap_usd = ?');
            args.push(patch.monthlyCapUsd);
        }
        if (patch.enabled !== undefined) {
            sets.push('enabled = ?');
            args.push(patch.enabled ? 1 : 0);
        }
        if (patch.updatedBy !== undefined) {
            sets.push('updated_by = ?');
            args.push(patch.updatedBy);
        } else {
            args.push(before.updatedBy);
        }
        db.run(`UPDATE budgets SET ${sets.join(', ')} WHERE id = ?`, [...args, id]);
        return require(id);
    }

    function remove(id: number): boolean {
        return db.run('DELETE FROM budgets WHERE id = ?', [id]).changes > 0;
    }

    function markWarned(id: number, period: string): void {
        db.run('UPDATE budgets SET warned_period = ?, updated_at = ? WHERE id = ?', [period, nowIso(), id]);
    }

    function markExceeded(id: number, period: string): void {
        db.run('UPDATE budgets SET exceeded_period = ?, updated_at = ? WHERE id = ?', [period, nowIso(), id]);
    }

    return { create, get, require, getByScopeTarget, list, update, remove, markWarned, markExceeded };
}
