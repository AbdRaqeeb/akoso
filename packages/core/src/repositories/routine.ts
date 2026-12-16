/** Routine SQL: the `routines` table. No issue creation, no cron logic. */

import { appError, dumps, loads, nowIso } from '@akoso/shared';
import type {
    NewRoutine,
    Routine,
    RoutineFilter,
    RoutineIssueTemplate,
    RoutineRepository,
    RoutineStore,
    RoutineUpdate,
} from '../types/routine';
import { normalizeRoutineTemplate } from '../types/routine';

interface Row {
    id: number;
    project: string;
    name: string;
    cron: string;
    webhook_secret: string;
    issue_template: string;
    assignee: string | null;
    enabled: number;
    last_run_at: string | null;
    created_by: string | null;
    updated_by: string | null;
    created_at: string;
    updated_at: string;
}

function toRoutine(row: Row): Routine {
    const stored = loads<Partial<RoutineIssueTemplate>>(row.issue_template, {});
    return {
        id: row.id,
        project: row.project,
        name: row.name,
        cron: row.cron,
        webhookSecret: row.webhook_secret,
        issueTemplate: {
            title: typeof stored.title === 'string' ? stored.title : '',
            body: typeof stored.body === 'string' ? stored.body : '',
            acceptance: Array.isArray(stored.acceptance) ? stored.acceptance : [],
            labels: Array.isArray(stored.labels) ? stored.labels : [],
            priority: typeof stored.priority === 'number' ? stored.priority : 2,
        },
        assignee: row.assignee,
        enabled: Boolean(row.enabled),
        lastRunAt: row.last_run_at,
        createdBy: row.created_by,
        updatedBy: row.updated_by,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

function cleanName(name: string): string {
    const trimmed = name.trim();
    if (!trimmed) throw appError('routine/invalid', 'a routine needs a name');
    return trimmed;
}

function cleanAssignee(assignee: string | null | undefined): string | null {
    if (assignee === undefined || assignee === null) return null;
    const trimmed = assignee.trim();
    return trimmed || null;
}

export function newRoutineRepository({ DB }: RoutineStore): RoutineRepository {
    const db = DB;

    function get(id: number): Routine | null {
        const row = db.query('SELECT * FROM routines WHERE id = ?').get(id) as Row | null;
        return row ? toRoutine(row) : null;
    }

    function require(id: number): Routine {
        const routine = get(id);
        if (!routine) throw appError('routine/not-found', `no routine ${id}`);
        return routine;
    }

    function list(filter: RoutineFilter = {}): Routine[] {
        const where: string[] = [];
        const params: (string | number)[] = [];
        if (filter.project !== undefined) {
            where.push('project = ?');
            params.push(filter.project);
        }
        if (filter.projects !== undefined) {
            if (!filter.projects.length) return [];
            where.push(`project IN (${filter.projects.map(() => '?').join(',')})`);
            params.push(...filter.projects);
        }
        if (filter.enabled !== undefined) {
            where.push('enabled = ?');
            params.push(filter.enabled ? 1 : 0);
        }
        if (filter.name !== undefined) {
            where.push('name = ?');
            params.push(filter.name);
        }
        const sql = `SELECT * FROM routines ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id`;
        return (db.query(sql).all(...params) as Row[]).map(toRoutine);
    }

    function duplicateName(project: string, name: string, exceptId?: number): boolean {
        const row = db.query('SELECT id FROM routines WHERE project = ? AND name = ?').get(project, name) as {
            id: number;
        } | null;
        return Boolean(row && row.id !== exceptId);
    }

    function create(input: NewRoutine, actor?: string | null): Routine {
        const project = input.project.trim();
        if (!project) throw appError('routine/invalid', 'a routine needs a project');
        const name = cleanName(input.name);
        if (duplicateName(project, name)) {
            throw appError('routine/conflict', `routine "${name}" already exists in ${project}`);
        }
        const cron = input.cron?.trim();
        if (!cron) throw appError('routine/invalid', 'a routine needs a cron expression');
        const secret = input.webhookSecret?.trim();
        if (!secret) throw appError('routine/invalid', 'a routine needs a webhook secret');
        const template = normalizeRoutineTemplate(input.issueTemplate);
        const now = nowIso();
        const actorName = actor ?? input.createdBy ?? null;
        const result = db.run(
            `INSERT INTO routines (
                project, name, cron, webhook_secret, issue_template, assignee, enabled,
                created_by, updated_by, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                project,
                name,
                cron,
                secret,
                dumps(template),
                cleanAssignee(input.assignee),
                input.enabled === false ? 0 : 1,
                actorName,
                actorName,
                now,
                now,
            ]
        );
        return require(Number(result.lastInsertRowid));
    }

    function update(id: number, patch: RoutineUpdate, actor?: string | null): Routine {
        const before = require(id);
        const sets: string[] = [];
        const params: (string | number | null)[] = [];
        const set = (column: string, value: string | number | null) => {
            sets.push(`${column} = ?`);
            params.push(value);
        };
        if (patch.name !== undefined) {
            const name = cleanName(patch.name);
            if (duplicateName(before.project, name, id)) {
                throw appError('routine/conflict', `routine "${name}" already exists in ${before.project}`);
            }
            set('name', name);
        }
        if (patch.cron !== undefined) {
            const cron = patch.cron.trim();
            if (!cron) throw appError('routine/invalid', 'a routine needs a cron expression');
            set('cron', cron);
        }
        if (patch.issueTemplate !== undefined) {
            set('issue_template', dumps(normalizeRoutineTemplate(patch.issueTemplate)));
        }
        if (patch.assignee !== undefined) set('assignee', cleanAssignee(patch.assignee));
        if (patch.enabled !== undefined) set('enabled', patch.enabled ? 1 : 0);
        if (patch.webhookSecret !== undefined) {
            const secret = patch.webhookSecret.trim();
            if (!secret) throw appError('routine/invalid', 'a routine needs a webhook secret');
            set('webhook_secret', secret);
        }
        if (actor !== undefined) set('updated_by', actor);
        if (sets.length) {
            set('updated_at', nowIso());
            db.run(`UPDATE routines SET ${sets.join(', ')} WHERE id = ?`, [...params, id]);
        }
        return require(id);
    }

    function remove(id: number): boolean {
        return db.run('DELETE FROM routines WHERE id = ?', [id]).changes > 0;
    }

    function markRun(id: number, at: string): Routine {
        db.run('UPDATE routines SET last_run_at = ? WHERE id = ?', [at, id]);
        return require(id);
    }

    return { get, require, list, create, update, delete: remove, markRun };
}
