/** Activity SQL: one row per noteworthy thing that happened. */

import type { Database } from '@akoso/db';
import { nowIso } from '@akoso/shared';
import type { Activity, ActivityRepository, NewActivity } from '../types/activity';

interface Row {
    id: number;
    ts: string;
    project: string | null;
    task: string | null;
    actor: string | null;
    kind: string;
    message: string;
    data: string;
}

const toActivity = (r: Row): Activity => ({
    id: r.id,
    ts: r.ts,
    project: r.project,
    task: r.task,
    actor: r.actor ?? null,
    kind: r.kind,
    message: r.message,
    data: JSON.parse(r.data || '{}'),
});

export function newActivityRepository({ DB }: { DB: Database }): ActivityRepository {
    const db = DB;

    function create(input: NewActivity): Activity {
        const ts = input.ts ?? nowIso();
        const row = db
            .query(
                `INSERT INTO activity (ts, project, task, actor, kind, message, data)
                 VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`
            )
            .get(
                ts,
                input.project ?? null,
                input.task ?? null,
                input.actor ?? null,
                input.kind,
                input.message ?? '',
                JSON.stringify(input.data ?? {})
            ) as Row;
        return toActivity(row);
    }

    function list(filter: { project?: string; projects?: string[]; limit?: number } = {}): Activity[] {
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
        const sql = `SELECT * FROM activity ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`;
        return (db.query(sql).all(...args, filter.limit ?? 100) as Row[]).map(toActivity);
    }

    return { create, list };
}
