/** Issue SQL: issues, deps, labels and comments. No events, no business rules. */

import { ISSUE_STATUSES, type IssueStatus, writeTx } from '@akoso/db';
import { appError, dumps, loads, nowIso, pidAlive } from '@akoso/shared';
import {
    CLOSED_STATUSES,
    type Issue,
    type IssueFilter,
    type IssuePatch,
    type IssueRepository,
    type IssueStore,
    type NewIssue,
} from '../types/issue';

/** The owner string a process uses to check out an issue: `pid:<n>:<label>`. */
export const lockOwner = (label: string, pid = process.pid): string => `pid:${pid}:${label}`;

export function lockIsStale(owner: string | null): boolean {
    if (!owner) return true;
    const match = owner.match(/^pid:(\d+):/);
    return match ? !pidAlive(Number(match[1])) : false;
}

interface Row {
    id: number;
    project: string;
    key: string;
    title: string;
    body: string;
    acceptance: string;
    status: IssueStatus;
    priority: number;
    assignee: string | null;
    parent_key: string | null;
    goal_id: number | null;
    source: string;
    source_ref: string | null;
    position: number;
    created_by: string | null;
    updated_by: string | null;
    locked_by: string | null;
    locked_at: string | null;
    labels: string | null;
    blocked_by: string | null;
    blocked_reason: string | null;
    blocked_at: string | null;
    created_at: string;
    updated_at: string;
    closed_at: string | null;
}

const SELECT = `
    SELECT i.*, p.key AS parent_key,
        (SELECT group_concat(label, char(31)) FROM (SELECT label FROM issue_labels WHERE issue_id = i.id ORDER BY label)) AS labels,
        (SELECT group_concat(b.key, char(31)) FROM issue_deps d JOIN issues b ON b.id = d.blocked_by_id WHERE d.issue_id = i.id) AS blocked_by
    FROM issues i LEFT JOIN issues p ON p.id = i.parent_id`;

const split = (value: string | null) => (value ? value.split('\u001f') : []);

function toIssue(row: Row): Issue {
    return {
        id: row.id,
        project: row.project,
        key: row.key,
        title: row.title,
        body: row.body,
        acceptance: loads<string[]>(row.acceptance, []),
        status: row.status,
        priority: row.priority,
        assignee: row.assignee,
        parentKey: row.parent_key,
        goalId: row.goal_id ?? null,
        source: row.source,
        sourceRef: row.source_ref,
        position: row.position,
        createdBy: row.created_by ?? null,
        updatedBy: row.updated_by ?? null,
        lockedBy: row.locked_by,
        lockedAt: row.locked_at,
        labels: split(row.labels),
        blockedBy: split(row.blocked_by).sort(),
        blockedReason: row.blocked_reason ?? null,
        blockedAt: row.blocked_at ?? null,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        closedAt: row.closed_at,
    };
}

function checkStatus(status: string): IssueStatus {
    if (!(ISSUE_STATUSES as readonly string[]).includes(status)) {
        throw appError('issue/invalid', `unknown status "${status}" (use one of: ${ISSUE_STATUSES.join(', ')})`);
    }
    return status as IssueStatus;
}

function checkPriority(priority: number): number {
    if (!Number.isInteger(priority) || priority < 0 || priority > 4) {
        throw appError('issue/invalid', 'priority must be 0 (urgent) to 4 (none)');
    }
    return priority;
}

export function newIssueRepository({ DB }: IssueStore): IssueRepository {
    const db = DB;

    function idOf(project: string, key: string): number {
        const row = db.query('SELECT id FROM issues WHERE project = ? AND key = ?').get(project, key) as {
            id: number;
        } | null;
        if (!row) throw appError('issue/not-found', `no issue ${key} in ${project}`);
        return row.id;
    }

    function get(project: string, key: string): Issue | null {
        const row = db.query(`${SELECT} WHERE i.project = ? AND i.key = ?`).get(project, key) as Row | null;
        return row ? toIssue(row) : null;
    }

    function require(project: string, key: string): Issue {
        const issue = get(project, key);
        if (!issue) throw appError('issue/not-found', `no issue ${key} in ${project}`);
        return issue;
    }

    function list(filter: IssueFilter = {}): Issue[] {
        const where: string[] = [];
        const params: (string | number)[] = [];
        if (filter.project) {
            where.push('i.project = ?');
            params.push(filter.project);
        }
        if (filter.projects) {
            if (!filter.projects.length) return [];
            where.push(`i.project IN (${filter.projects.map(() => '?').join(',')})`);
            params.push(...filter.projects);
        }
        if (filter.status) {
            const statuses = (Array.isArray(filter.status) ? filter.status : [filter.status]).map(checkStatus);
            where.push(`i.status IN (${statuses.map(() => '?').join(',')})`);
            params.push(...statuses);
        }
        if (filter.assignee) {
            where.push('i.assignee = ?');
            params.push(filter.assignee);
        }
        if (filter.label) {
            where.push('EXISTS (SELECT 1 FROM issue_labels l WHERE l.issue_id = i.id AND l.label = ?)');
            params.push(filter.label);
        }
        if (filter.parentKey) {
            where.push('p.key = ?');
            params.push(filter.parentKey);
        }
        if (filter.goalId !== undefined) {
            if (filter.goalId === null) where.push('i.goal_id IS NULL');
            else {
                where.push('i.goal_id = ?');
                params.push(filter.goalId);
            }
        }
        if (filter.source) {
            where.push('i.source = ?');
            params.push(filter.source);
        }
        if (filter.text) {
            where.push("(i.key LIKE ? ESCAPE '\\' OR i.title LIKE ? ESCAPE '\\' OR i.body LIKE ? ESCAPE '\\')");
            const like = `%${filter.text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
            params.push(like, like, like);
        }
        const sql = `${SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY i.project, i.position, i.id`;
        return (db.query(sql).all(...params) as Row[]).map(toIssue);
    }

    function nextKey(project: string): string {
        const rows = db.query("SELECT key FROM issues WHERE project = ? AND key GLOB 'T-[0-9]*'").all(project) as {
            key: string;
        }[];
        const max = rows.reduce((m, r) => Math.max(m, Number(r.key.slice(2)) || 0), 0);
        return `T-${max + 1}`;
    }

    function setLabelsById(id: number, labels: string[]): void {
        db.run('DELETE FROM issue_labels WHERE issue_id = ?', [id]);
        for (const label of new Set(labels.map((l) => l.trim()).filter(Boolean))) {
            db.run('INSERT INTO issue_labels (issue_id, label) VALUES (?, ?)', [id, label]);
        }
    }

    function isDescendantOrSelf(candidate: number, root: number): boolean {
        const row = db
            .query(
                `WITH RECURSIVE tree(id) AS (SELECT ? UNION SELECT i.id FROM issues i JOIN tree t ON i.parent_id = t.id)
                 SELECT 1 AS hit FROM tree WHERE id = ?`
            )
            .get(root, candidate);
        return Boolean(row);
    }

    function waitsOn(from: number, to: number): boolean {
        const row = db
            .query(
                `WITH RECURSIVE chain(id) AS (SELECT ? UNION SELECT d.blocked_by_id FROM issue_deps d JOIN chain c ON d.issue_id = c.id)
                 SELECT 1 AS hit FROM chain WHERE id = ?`
            )
            .get(from, to);
        return Boolean(row);
    }

    function addBlockerById(project: string, id: number, blockerId: number): void {
        if (id === blockerId) throw appError('issue/conflict', 'an issue cannot block itself');
        if (waitsOn(blockerId, id)) {
            const blocker = db.query('SELECT key FROM issues WHERE id = ?').get(blockerId) as { key: string };
            throw appError(
                'issue/conflict',
                `${blocker.key} already waits on this issue in ${project}; that would make a loop`
            );
        }
        db.run('INSERT OR IGNORE INTO issue_deps (issue_id, blocked_by_id) VALUES (?, ?)', [id, blockerId]);
    }

    /** A goal may be linked to an issue in the same project, or to that project's portfolio mission. */
    function checkGoalId(project: string, goalId: number | null): number | null {
        if (goalId === null) return null;
        if (!Number.isInteger(goalId) || goalId <= 0) throw appError('issue/invalid', 'goalId must be a goal id');
        const row = db.query('SELECT id, project, portfolio_id FROM goals WHERE id = ?').get(goalId) as {
            id: number;
            project: string | null;
            portfolio_id: string | null;
        } | null;
        if (!row) throw appError('issue/invalid', `no goal ${goalId}`);
        if (row.project !== null && row.project !== project) {
            throw appError('issue/invalid', `goal ${goalId} belongs to ${row.project}, not ${project}`);
        }
        if (row.project === null && row.portfolio_id !== null) {
            const projectRow = db.query('SELECT portfolio_id FROM projects WHERE name = ?').get(project) as {
                portfolio_id: string | null;
            } | null;
            const projectPortfolio = projectRow?.portfolio_id ?? 'default';
            if (row.portfolio_id !== projectPortfolio) {
                throw appError(
                    'issue/invalid',
                    `goal ${goalId} belongs to portfolio ${row.portfolio_id}, not ${project}`
                );
            }
        }
        return row.id;
    }

    function create(input: NewIssue, actor?: string): Issue {
        const title = input.title.trim();
        if (!title) throw appError('issue/invalid', 'an issue needs a title');
        const issue = writeTx(db, () => {
            const key = input.key?.trim() || nextKey(input.project);
            if (get(input.project, key))
                throw appError('issue/conflict', `issue ${key} already exists in ${input.project}`);
            const now = nowIso();
            const parentId = input.parentKey ? idOf(input.project, input.parentKey) : null;
            const position =
                input.position ??
                (
                    db
                        .query('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM issues WHERE project = ?')
                        .get(input.project) as { p: number }
                ).p;
            const status = checkStatus(input.status ?? 'todo');
            const goalId = checkGoalId(input.project, input.goalId ?? null);
            db.run(
                `INSERT INTO issues (project, key, title, body, acceptance, status, priority, assignee, parent_id, goal_id, source, source_ref, position, created_by, updated_by, created_at, updated_at, closed_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    input.project,
                    key,
                    title,
                    input.body ?? '',
                    dumps(input.acceptance ?? []),
                    status,
                    checkPriority(input.priority ?? 2),
                    input.assignee ?? null,
                    parentId,
                    goalId,
                    input.source ?? 'native',
                    input.sourceRef ?? null,
                    position,
                    actor ?? input.createdBy ?? null,
                    actor ?? input.createdBy ?? null,
                    now,
                    now,
                    CLOSED_STATUSES.includes(status) ? now : null,
                ]
            );
            const id = idOf(input.project, key);
            setLabelsById(id, input.labels ?? []);
            for (const blocker of input.blockedBy ?? [])
                addBlockerById(input.project, id, idOf(input.project, blocker));
            return require(input.project, key);
        });
        return issue;
    }

    function update(project: string, key: string, patch: IssuePatch, actor?: string): Issue {
        const before = require(project, key);
        const after = writeTx(db, () => {
            const sets: string[] = [];
            const params: (string | number | null)[] = [];
            const set = (column: string, value: string | number | null) => {
                sets.push(`${column} = ?`);
                params.push(value);
            };
            if (patch.title !== undefined) {
                if (!patch.title.trim()) throw appError('issue/invalid', 'an issue needs a title');
                set('title', patch.title.trim());
            }
            if (patch.body !== undefined) set('body', patch.body);
            if (patch.acceptance !== undefined) set('acceptance', dumps(patch.acceptance));
            if (patch.priority !== undefined) set('priority', checkPriority(patch.priority));
            if (patch.assignee !== undefined) set('assignee', patch.assignee);
            if (patch.position !== undefined) set('position', patch.position);
            if (patch.sourceRef !== undefined) set('source_ref', patch.sourceRef);
            if (patch.goalId !== undefined) set('goal_id', checkGoalId(project, patch.goalId));
            if (patch.parentKey !== undefined) {
                const parentId = patch.parentKey ? idOf(project, patch.parentKey) : null;
                if (parentId !== null && isDescendantOrSelf(parentId, before.id)) {
                    throw appError(
                        'issue/conflict',
                        `${patch.parentKey} is ${key} or one of its sub-issues; that would make a loop`
                    );
                }
                set('parent_id', parentId);
            }
            if (patch.status !== undefined && patch.status !== before.status) {
                const status = checkStatus(patch.status);
                set('status', status);
                set('closed_at', CLOSED_STATUSES.includes(status) ? nowIso() : null);
                if (CLOSED_STATUSES.includes(status)) {
                    set('locked_by', null);
                    set('locked_at', null);
                }
                if (status !== 'blocked' && patch.blockedReason === undefined) {
                    set('blocked_reason', null);
                    set('blocked_at', null);
                }
            }
            if (patch.blockedReason !== undefined) set('blocked_reason', patch.blockedReason);
            if (patch.blockedAt !== undefined) set('blocked_at', patch.blockedAt);
            if (actor !== undefined) set('updated_by', actor);
            if (sets.length) {
                set('updated_at', nowIso());
                db.run(`UPDATE issues SET ${sets.join(', ')} WHERE id = ?`, [...params, before.id]);
            }
            if (patch.labels !== undefined) setLabelsById(before.id, patch.labels);
            return require(project, key);
        });
        return after;
    }

    function setStatus(project: string, key: string, status: IssueStatus, actor?: string): Issue {
        return update(project, key, { status }, actor);
    }

    function remove(project: string, key: string): boolean {
        return db.run('DELETE FROM issues WHERE project = ? AND key = ?', [project, key]).changes > 0;
    }

    function touch(id: number, actor?: string): void {
        db.run('UPDATE issues SET updated_by = COALESCE(?, updated_by), updated_at = ? WHERE id = ?', [
            actor ?? null,
            nowIso(),
            id,
        ]);
    }

    function addBlocker(project: string, key: string, blockerKey: string, actor?: string): Issue {
        const issueId = idOf(project, key);
        writeTx(db, () => {
            addBlockerById(project, issueId, idOf(project, blockerKey));
            touch(issueId, actor);
        });
        return require(project, key);
    }

    function removeBlocker(project: string, key: string, blockerKey: string, actor?: string): Issue {
        const issueId = idOf(project, key);
        writeTx(db, () => {
            db.run('DELETE FROM issue_deps WHERE issue_id = ? AND blocked_by_id = ?', [
                issueId,
                idOf(project, blockerKey),
            ]);
            touch(issueId, actor);
        });
        return require(project, key);
    }

    function openBlockers(project: string, key: string): string[] {
        const rows = db
            .query(
                `SELECT b.key FROM issue_deps d JOIN issues b ON b.id = d.blocked_by_id
                 WHERE d.issue_id = ? AND b.status NOT IN ('done','cancelled') ORDER BY b.key`
            )
            .all(idOf(project, key)) as { key: string }[];
        return rows.map((r) => r.key);
    }

    function sourceStates(project: string, source: string): { key: string; state: string | null }[] {
        return db
            .query('SELECT key, source_state AS state FROM issues WHERE project = ? AND source = ?')
            .all(project, source) as { key: string; state: string | null }[];
    }

    function setSourceState(project: string, key: string, state: string): void {
        db.run('UPDATE issues SET source_state = ? WHERE project = ? AND key = ?', [state, project, key]);
    }

    function ready(
        project: string,
        opts: { assignee?: string; isStale?: (owner: string | null) => boolean } = {}
    ): Issue[] {
        const isStale = opts.isStale ?? lockIsStale;
        const rows = db
            .query(
                `${SELECT}
                 WHERE i.project = ? AND i.status = 'todo'
                   AND NOT EXISTS (SELECT 1 FROM issue_deps d JOIN issues b ON b.id = d.blocked_by_id
                                   WHERE d.issue_id = i.id AND b.status NOT IN ('done','cancelled'))
                 ORDER BY i.priority, i.position, i.id`
            )
            .all(project) as Row[];
        return rows
            .map(toIssue)
            .filter((i) => !opts.assignee || !i.assignee || i.assignee === opts.assignee)
            .filter((i) => !i.lockedBy || isStale(i.lockedBy));
    }

    function checkout(
        project: string,
        key: string,
        owner: string,
        isStale: (owner: string | null) => boolean = lockIsStale,
        actor?: string
    ): Issue | null {
        const result = writeTx(db, () => {
            const issue = require(project, key);
            if (CLOSED_STATUSES.includes(issue.status)) throw appError('issue/conflict', `${key} is ${issue.status}`);
            if (issue.lockedBy && issue.lockedBy !== owner && !isStale(issue.lockedBy)) return null;
            const now = nowIso();
            db.run(
                "UPDATE issues SET locked_by = ?, locked_at = ?, status = 'in_progress', blocked_reason = NULL, blocked_at = NULL, updated_by = COALESCE(?, updated_by), updated_at = ? WHERE id = ?",
                [owner, now, actor ?? null, now, issue.id]
            );
            return { before: issue, after: require(project, key) };
        });
        if (!result) return null;
        return result.after;
    }

    function claimNext(
        project: string,
        owner: string,
        opts: { assignee?: string; isStale?: (owner: string | null) => boolean } = {},
        actor?: string
    ): Issue | null {
        const result = writeTx(db, () => {
            const next = ready(project, opts)[0];
            if (!next) return null;
            const now = nowIso();
            db.run(
                "UPDATE issues SET locked_by = ?, locked_at = ?, status = 'in_progress', blocked_reason = NULL, blocked_at = NULL, updated_by = COALESCE(?, updated_by), updated_at = ? WHERE id = ?",
                [owner, now, actor ?? null, now, next.id]
            );
            return { before: next, after: require(project, next.key) };
        });
        if (!result) return null;
        return result.after;
    }

    function release(project: string, key: string, owner: string, status?: IssueStatus, actor?: string): Issue {
        const issue = require(project, key);
        if (issue.lockedBy && issue.lockedBy !== owner) {
            throw appError('issue/conflict', `${key} is checked out by ${issue.lockedBy}, not ${owner}`);
        }
        db.run(
            'UPDATE issues SET locked_by = NULL, locked_at = NULL, updated_by = COALESCE(?, updated_by), updated_at = ? WHERE id = ?',
            [actor ?? null, nowIso(), issue.id]
        );
        return status && status !== issue.status ? setStatus(project, key, status, actor) : require(project, key);
    }

    function counts(project: string): Record<IssueStatus, number> {
        const out = Object.fromEntries(ISSUE_STATUSES.map((s) => [s, 0])) as Record<IssueStatus, number>;
        const rows = db
            .query('SELECT status, COUNT(*) AS n FROM issues WHERE project = ? GROUP BY status')
            .all(project) as { status: IssueStatus; n: number }[];
        for (const row of rows) out[row.status] = row.n;
        return out;
    }

    return {
        get,
        require,
        list,
        nextKey,
        create,
        update,
        setStatus,
        delete: remove,
        addBlocker,
        removeBlocker,
        openBlockers,
        sourceStates,
        setSourceState,
        ready,
        checkout,
        claimNext,
        release,
        counts,
    };
}
