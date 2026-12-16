/** Approval SQL: the v1 `approvals` table (kind, status, subject, payload, decision). */

import type { ApprovalStatus } from '@akoso/db';
import { appError, dumps, loads, nowIso } from '@akoso/shared';
import type {
    Approval,
    ApprovalDecision,
    ApprovalFilter,
    ApprovalRepository,
    ApprovalStore,
    NewApproval,
} from '../types/approval';

interface Row {
    id: number;
    project: string | null;
    kind: string;
    status: ApprovalStatus;
    subject: string;
    payload: string;
    requested_by: string | null;
    decided_by: string | null;
    note: string | null;
    created_at: string;
    decided_at: string | null;
}

const toApproval = (row: Row): Approval => ({
    id: row.id,
    project: row.project,
    kind: row.kind,
    status: row.status,
    subject: row.subject,
    payload: loads<Record<string, unknown>>(row.payload, {}),
    requestedBy: row.requested_by,
    decidedBy: row.decided_by,
    note: row.note,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
});

export function newApprovalRepository({ DB }: ApprovalStore): ApprovalRepository {
    const db = DB;

    function get(id: number): Approval | null {
        const row = db.query('SELECT * FROM approvals WHERE id = ?').get(id) as Row | null;
        return row ? toApproval(row) : null;
    }

    function require(id: number): Approval {
        const approval = get(id);
        if (!approval) throw appError('approval/not-found', `no approval ${id}`);
        return approval;
    }

    function create(input: NewApproval): Approval {
        const row = db
            .query(
                `INSERT INTO approvals (project, kind, status, subject, payload, requested_by, note, created_at)
                 VALUES (?, ?, 'pending', ?, ?, ?, ?, ?) RETURNING *`
            )
            .get(
                input.project ?? null,
                input.kind,
                input.subject,
                dumps(input.payload ?? {}),
                input.requestedBy ?? null,
                input.note ?? null,
                nowIso()
            ) as Row;
        return toApproval(row);
    }

    function list(filter: ApprovalFilter = {}): Approval[] {
        const where: string[] = [];
        const params: (string | number)[] = [];
        if (filter.project) {
            where.push('project = ?');
            params.push(filter.project);
        }
        if (filter.kind) {
            where.push('kind = ?');
            params.push(filter.kind);
        }
        if (filter.status) {
            where.push('status = ?');
            params.push(filter.status);
        }
        if (filter.subject) {
            where.push('subject = ?');
            params.push(filter.subject);
        }
        const sql = `SELECT * FROM approvals ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`;
        return (db.query(sql).all(...params, filter.limit ?? 100) as Row[]).map(toApproval);
    }

    function decide(id: number, decision: ApprovalDecision): Approval {
        const before = require(id);
        const sets = ['status = ?', 'decided_by = ?', 'decided_at = ?'];
        const params: (string | number | null)[] = [decision.status, decision.decidedBy ?? before.decidedBy, nowIso()];
        if (decision.note !== undefined) {
            sets.push('note = ?');
            params.push(decision.note);
        }
        db.run(`UPDATE approvals SET ${sets.join(', ')} WHERE id = ?`, [...params, id]);
        return require(id);
    }

    return { create, get, require, list, decide };
}
