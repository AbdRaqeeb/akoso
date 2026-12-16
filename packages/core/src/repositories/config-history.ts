/** Config history SQL: the `config_history` table (v13). SQL only. */

import { appError, nowIso } from '@akoso/shared';
import type {
    ConfigHistoryEntry,
    ConfigHistoryFilter,
    ConfigHistoryRepository,
    ConfigHistoryTarget,
    NewConfigHistory,
} from '../types/config-history';

interface Row {
    id: number;
    project: string | null;
    target: ConfigHistoryTarget;
    path: string;
    snapshot: string;
    previous: string | null;
    diff: string;
    who: string | null;
    action: string;
    message: string;
    created_at: string;
}

const toEntry = (row: Row): ConfigHistoryEntry => ({
    id: row.id,
    project: row.project,
    target: row.target,
    path: row.path,
    snapshot: row.snapshot,
    previous: row.previous,
    diff: row.diff,
    who: row.who,
    action: row.action ?? '',
    message: row.message ?? '',
    createdAt: row.created_at,
});

export function newConfigHistoryRepository({ DB }: { DB: import('@akoso/db').Database }): ConfigHistoryRepository {
    const db = DB;

    function get(id: number): ConfigHistoryEntry | null {
        const row = db.query('SELECT * FROM config_history WHERE id = ?').get(id) as Row | null;
        return row ? toEntry(row) : null;
    }

    function require(id: number): ConfigHistoryEntry {
        const entry = get(id);
        if (!entry) throw appError('config-history/not-found', `no config history entry ${id}`);
        return entry;
    }

    function create(input: NewConfigHistory): ConfigHistoryEntry {
        const row = db
            .query(
                `INSERT INTO config_history
                    (project, target, path, snapshot, previous, diff, who, action, message, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`
            )
            .get(
                input.project ?? null,
                input.target,
                input.path,
                input.snapshot,
                input.previous ?? null,
                input.diff ?? '',
                input.who ?? null,
                input.action ?? '',
                input.message ?? '',
                input.createdAt ?? nowIso()
            ) as Row;
        return toEntry(row);
    }

    function list(filter: ConfigHistoryFilter = {}): ConfigHistoryEntry[] {
        const where: string[] = [];
        const args: (string | number)[] = [];
        if (filter.project) {
            where.push('project = ?');
            args.push(filter.project);
        } else {
            if (filter.projects) {
                const choices: string[] = [];
                if (filter.projects.length) {
                    choices.push(`project IN (${filter.projects.map(() => '?').join(', ')})`);
                    args.push(...filter.projects);
                }
                if (filter.includeGlobal) choices.push('project IS NULL');
                if (!choices.length) return [];
                where.push(`(${choices.join(' OR ')})`);
            } else if (filter.includeGlobal === false) {
                where.push('project IS NOT NULL');
            }
        }
        if (filter.target) {
            where.push('target = ?');
            args.push(filter.target);
        }
        const sql = `SELECT * FROM config_history ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`;
        return (db.query(sql).all(...args, filter.limit ?? 100) as Row[]).map(toEntry);
    }

    return { create, get, require, list };
}
