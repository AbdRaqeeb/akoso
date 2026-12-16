/** Goal SQL: the mission and project goals. No tree/progress logic, no access checks. */

import { writeTx } from '@akoso/db';
import { appError, nowIso } from '@akoso/shared';
import type {
    Goal,
    GoalCountRow,
    GoalFilter,
    GoalPatch,
    GoalRepository,
    GoalStatus,
    GoalStore,
    NewGoal,
} from '../types/goal';
import { GOAL_STATUSES } from '../types/goal';

interface Row {
    id: number;
    project: string | null;
    portfolio_id: string | null;
    parent_id: number | null;
    title: string;
    body: string;
    status: GoalStatus;
    owner_agent: string | null;
    created_by: string | null;
    updated_by: string | null;
    created_at: string;
    updated_at: string;
}

function toGoal(row: Row): Goal {
    return {
        id: row.id,
        project: row.project,
        portfolioId: row.portfolio_id ?? null,
        parentId: row.parent_id,
        title: row.title,
        body: row.body,
        status: row.status,
        ownerAgent: row.owner_agent,
        createdBy: row.created_by,
        updatedBy: row.updated_by,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

function checkStatus(status: string): GoalStatus {
    if (!(GOAL_STATUSES as readonly string[]).includes(status)) {
        throw appError('goal/invalid', `unknown goal status "${status}" (use one of: ${GOAL_STATUSES.join(', ')})`);
    }
    return status as GoalStatus;
}

export function newGoalRepository({ DB }: GoalStore): GoalRepository {
    const db = DB;

    function get(id: number): Goal | null {
        const row = db.query('SELECT * FROM goals WHERE id = ?').get(id) as Row | null;
        return row ? toGoal(row) : null;
    }

    function require(id: number): Goal {
        const goal = get(id);
        if (!goal) throw appError('goal/not-found', `no goal ${id}`);
        return goal;
    }

    function list(filter: GoalFilter = {}): Goal[] {
        const where: string[] = [];
        const params: (string | number | null)[] = [];
        if (filter.project !== undefined) {
            if (filter.project === null) where.push('project IS NULL');
            else {
                where.push('project = ?');
                params.push(filter.project);
            }
        }
        if (filter.portfolioId !== undefined) {
            if (filter.portfolioId === null) where.push('portfolio_id IS NULL');
            else {
                where.push('portfolio_id = ?');
                params.push(filter.portfolioId);
            }
        }
        if (filter.parentId !== undefined) {
            if (filter.parentId === null) where.push('parent_id IS NULL');
            else {
                where.push('parent_id = ?');
                params.push(filter.parentId);
            }
        }
        if (filter.status) {
            where.push('status = ?');
            params.push(checkStatus(filter.status));
        }
        if (filter.visibleProjects !== undefined) {
            if (filter.visibleProjects.length) {
                where.push(`(project IS NULL OR project IN (${filter.visibleProjects.map(() => '?').join(',')}))`);
                params.push(...filter.visibleProjects);
            } else {
                where.push('project IS NULL');
            }
        }
        const sql = `SELECT * FROM goals ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id`;
        return (db.query(sql).all(...params) as Row[]).map(toGoal);
    }

    function create(input: NewGoal, actor?: string): Goal {
        const title = input.title.trim();
        if (!title) throw appError('goal/invalid', 'a goal needs a title');
        const status = checkStatus(input.status ?? 'active');
        const now = nowIso();
        const actorName = actor ?? input.createdBy ?? null;
        const result = db.run(
            `INSERT INTO goals (project, portfolio_id, parent_id, title, body, status, owner_agent, created_by, updated_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                input.project ?? null,
                input.portfolioId ?? null,
                input.parentId ?? null,
                title,
                input.body ?? '',
                status,
                input.ownerAgent ?? null,
                actorName,
                actorName,
                now,
                now,
            ]
        );
        return require(Number(result.lastInsertRowid));
    }

    function update(id: number, patch: GoalPatch, actor?: string): Goal {
        const before = require(id);
        const sets: string[] = [];
        const params: (string | number | null)[] = [];
        const set = (column: string, value: string | number | null) => {
            sets.push(`${column} = ?`);
            params.push(value);
        };
        if (patch.title !== undefined) {
            if (!patch.title.trim()) throw appError('goal/invalid', 'a goal needs a title');
            set('title', patch.title.trim());
        }
        if (patch.body !== undefined) set('body', patch.body);
        if (patch.status !== undefined) set('status', checkStatus(patch.status));
        if (patch.parentId !== undefined) set('parent_id', patch.parentId);
        if (patch.ownerAgent !== undefined) set('owner_agent', patch.ownerAgent);
        if (actor !== undefined) set('updated_by', actor);
        if (sets.length) {
            set('updated_at', nowIso());
            db.run(`UPDATE goals SET ${sets.join(', ')} WHERE id = ?`, [...params, before.id]);
        }
        return require(id);
    }

    function remove(id: number): boolean {
        const before = get(id);
        if (!before) return false;
        return writeTx(db, () => {
            // Children move up to the deleted goal's parent instead of becoming roots.
            db.run('UPDATE goals SET parent_id = ?, updated_at = ? WHERE parent_id = ?', [
                before.parentId,
                nowIso(),
                id,
            ]);
            return db.run('DELETE FROM goals WHERE id = ?', [id]).changes > 0;
        });
    }

    function issueCounts(): GoalCountRow[] {
        const rows = db
            .query(
                `SELECT goal_id AS goalId, project, status, COUNT(*) AS count
                 FROM issues WHERE goal_id IS NOT NULL GROUP BY goal_id, project, status`
            )
            .all() as GoalCountRow[];
        return rows.map((row) => ({ ...row, count: Number(row.count) }));
    }

    return { get, require, list, create, update, delete: remove, issueCounts };
}
