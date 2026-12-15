/**
 * Native issues: the source of truth for tasks. Task sources (PLAN.md,
 * GitHub) sync into these; the board, the scheduler and agents read and
 * change them here.
 *
 * Every change that matters emits an event on the bus (issue.created,
 * issue.status_changed, issue.commented), so plugins and the dashboard can react.
 */

import { type Database, ISSUE_STATUSES, type IssueStatus, writeTx } from '@alakoso/db';
import { dumps, loads, nowIso, pidAlive } from '@alakoso/shared';
import type { EventBus } from './events';

export const OPEN_STATUSES: readonly IssueStatus[] = ['backlog', 'todo', 'in_progress', 'in_review', 'blocked'];
export const CLOSED_STATUSES: readonly IssueStatus[] = ['done', 'cancelled'];
export const PRIORITY_LABELS = ['urgent', 'high', 'medium', 'low', 'none'] as const;

export interface Issue {
    id: number;
    project: string;
    key: string;
    title: string;
    body: string;
    acceptance: string[];
    status: IssueStatus;
    priority: number;
    assignee: string | null;
    parentKey: string | null;
    source: string;
    sourceRef: string | null;
    position: number;
    lockedBy: string | null;
    lockedAt: string | null;
    labels: string[];
    /** Keys of issues that must be done first. */
    blockedBy: string[];
    createdAt: string;
    updatedAt: string;
    closedAt: string | null;
}

export interface Comment {
    id: number;
    author: string;
    authorKind: 'human' | 'agent' | 'system';
    body: string;
    runId: number | null;
    createdAt: string;
}

export interface NewIssue {
    project: string;
    /** Omit for native issues: T-1, T-2, … are assigned per project. */
    key?: string;
    title: string;
    body?: string;
    acceptance?: string[];
    status?: IssueStatus;
    priority?: number;
    assignee?: string | null;
    parentKey?: string | null;
    labels?: string[];
    blockedBy?: string[];
    source?: string;
    sourceRef?: string | null;
    position?: number;
}

export type IssuePatch = Partial<
    Pick<
        NewIssue,
        | 'title'
        | 'body'
        | 'acceptance'
        | 'status'
        | 'priority'
        | 'assignee'
        | 'parentKey'
        | 'labels'
        | 'position'
        | 'sourceRef'
    >
>;

export interface IssueFilter {
    project?: string;
    status?: IssueStatus | IssueStatus[];
    assignee?: string;
    label?: string;
    /** Matches key, title or body. */
    text?: string;
    parentKey?: string;
    source?: string;
}

export class IssueError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'IssueError';
    }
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
    source: string;
    source_ref: string | null;
    position: number;
    locked_by: string | null;
    locked_at: string | null;
    labels: string | null;
    blocked_by: string | null;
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
        source: row.source,
        sourceRef: row.source_ref,
        position: row.position,
        lockedBy: row.locked_by,
        lockedAt: row.locked_at,
        labels: split(row.labels),
        blockedBy: split(row.blocked_by).sort(),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        closedAt: row.closed_at,
    };
}

function checkStatus(status: string): IssueStatus {
    if (!(ISSUE_STATUSES as readonly string[]).includes(status)) {
        throw new IssueError(`unknown status "${status}" (use one of: ${ISSUE_STATUSES.join(', ')})`);
    }
    return status as IssueStatus;
}

function checkPriority(priority: number): number {
    if (!Number.isInteger(priority) || priority < 0 || priority > 4) {
        throw new IssueError('priority must be 0 (urgent) to 4 (none)');
    }
    return priority;
}

/**
 * The owner string a process uses to check out an issue: `pid:<n>` plus a
 * label. A lock whose pid is dead is stale and can be taken over.
 */
export const lockOwner = (label: string, pid = process.pid): string => `pid:${pid}:${label}`;

export function lockIsStale(owner: string | null): boolean {
    if (!owner) return true;
    const match = owner.match(/^pid:(\d+):/);
    return match ? !pidAlive(Number(match[1])) : false;
}

export class Issues {
    constructor(
        private db: Database,
        private bus?: EventBus
    ) {}

    private emit(event: Parameters<EventBus['emit']>[0]): void {
        // Fire and forget: a slow plugin never holds up a write.
        void this.bus?.emit(event);
    }

    private idOf(project: string, key: string): number {
        const row = this.db.query('SELECT id FROM issues WHERE project = ? AND key = ?').get(project, key) as {
            id: number;
        } | null;
        if (!row) throw new IssueError(`no issue ${key} in ${project}`);
        return row.id;
    }

    get(project: string, key: string): Issue | null {
        const row = this.db.query(`${SELECT} WHERE i.project = ? AND i.key = ?`).get(project, key) as Row | null;
        return row ? toIssue(row) : null;
    }

    require(project: string, key: string): Issue {
        const issue = this.get(project, key);
        if (!issue) throw new IssueError(`no issue ${key} in ${project}`);
        return issue;
    }

    list(filter: IssueFilter = {}): Issue[] {
        const where: string[] = [];
        const params: (string | number)[] = [];
        if (filter.project) {
            where.push('i.project = ?');
            params.push(filter.project);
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
        return (this.db.query(sql).all(...params) as Row[]).map(toIssue);
    }

    /** Next free native key for a project: T-1, T-2, … */
    nextKey(project: string): string {
        const rows = this.db.query("SELECT key FROM issues WHERE project = ? AND key GLOB 'T-[0-9]*'").all(project) as {
            key: string;
        }[];
        const max = rows.reduce((m, r) => Math.max(m, Number(r.key.slice(2)) || 0), 0);
        return `T-${max + 1}`;
    }

    create(input: NewIssue): Issue {
        const title = input.title.trim();
        if (!title) throw new IssueError('an issue needs a title');
        const issue = writeTx(this.db, () => {
            const key = input.key?.trim() || this.nextKey(input.project);
            if (this.get(input.project, key)) throw new IssueError(`issue ${key} already exists in ${input.project}`);
            const now = nowIso();
            const parentId = input.parentKey ? this.idOf(input.project, input.parentKey) : null;
            const position =
                input.position ??
                (
                    this.db
                        .query('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM issues WHERE project = ?')
                        .get(input.project) as { p: number }
                ).p;
            const status = checkStatus(input.status ?? 'todo');
            this.db.run(
                `INSERT INTO issues (project, key, title, body, acceptance, status, priority, assignee, parent_id, source, source_ref, position, created_at, updated_at, closed_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
                    input.source ?? 'native',
                    input.sourceRef ?? null,
                    position,
                    now,
                    now,
                    CLOSED_STATUSES.includes(status) ? now : null,
                ]
            );
            const id = this.idOf(input.project, key);
            this.setLabelsById(id, input.labels ?? []);
            for (const blocker of input.blockedBy ?? [])
                this.addBlockerById(input.project, id, this.idOf(input.project, blocker));
            return this.require(input.project, key);
        });
        this.emit({ type: 'issue.created', project: issue.project, key: issue.key, title: issue.title });
        return issue;
    }

    update(project: string, key: string, patch: IssuePatch): Issue {
        const before = this.require(project, key);
        const after = writeTx(this.db, () => {
            const sets: string[] = [];
            const params: (string | number | null)[] = [];
            const set = (column: string, value: string | number | null) => {
                sets.push(`${column} = ?`);
                params.push(value);
            };
            if (patch.title !== undefined) {
                if (!patch.title.trim()) throw new IssueError('an issue needs a title');
                set('title', patch.title.trim());
            }
            if (patch.body !== undefined) set('body', patch.body);
            if (patch.acceptance !== undefined) set('acceptance', dumps(patch.acceptance));
            if (patch.priority !== undefined) set('priority', checkPriority(patch.priority));
            if (patch.assignee !== undefined) set('assignee', patch.assignee);
            if (patch.position !== undefined) set('position', patch.position);
            if (patch.sourceRef !== undefined) set('source_ref', patch.sourceRef);
            if (patch.parentKey !== undefined) {
                const parentId = patch.parentKey ? this.idOf(project, patch.parentKey) : null;
                if (parentId !== null && this.isDescendantOrSelf(parentId, before.id)) {
                    throw new IssueError(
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
            }
            if (sets.length) {
                set('updated_at', nowIso());
                this.db.run(`UPDATE issues SET ${sets.join(', ')} WHERE id = ?`, [...params, before.id]);
            }
            if (patch.labels !== undefined) this.setLabelsById(before.id, patch.labels);
            return this.require(project, key);
        });
        if (after.status !== before.status) {
            this.emit({ type: 'issue.status_changed', project, key, from: before.status, to: after.status });
        }
        return after;
    }

    setStatus(project: string, key: string, status: IssueStatus): Issue {
        return this.update(project, key, { status });
    }

    delete(project: string, key: string): boolean {
        return this.db.run('DELETE FROM issues WHERE project = ? AND key = ?', [project, key]).changes > 0;
    }

    private setLabelsById(id: number, labels: string[]): void {
        this.db.run('DELETE FROM issue_labels WHERE issue_id = ?', [id]);
        for (const label of new Set(labels.map((l) => l.trim()).filter(Boolean))) {
            this.db.run('INSERT INTO issue_labels (issue_id, label) VALUES (?, ?)', [id, label]);
        }
    }

    /** True if `candidate` is `root` or below it in the parent tree. */
    private isDescendantOrSelf(candidate: number, root: number): boolean {
        const row = this.db
            .query(
                `WITH RECURSIVE tree(id) AS (SELECT ? UNION SELECT i.id FROM issues i JOIN tree t ON i.parent_id = t.id)
                 SELECT 1 AS hit FROM tree WHERE id = ?`
            )
            .get(root, candidate);
        return Boolean(row);
    }

    /** True if `from` already (transitively) waits on `to`. */
    private waitsOn(from: number, to: number): boolean {
        const row = this.db
            .query(
                `WITH RECURSIVE chain(id) AS (SELECT ? UNION SELECT d.blocked_by_id FROM issue_deps d JOIN chain c ON d.issue_id = c.id)
                 SELECT 1 AS hit FROM chain WHERE id = ?`
            )
            .get(from, to);
        return Boolean(row);
    }

    private addBlockerById(project: string, id: number, blockerId: number): void {
        if (id === blockerId) throw new IssueError('an issue cannot block itself');
        if (this.waitsOn(blockerId, id)) {
            const blocker = this.db.query('SELECT key FROM issues WHERE id = ?').get(blockerId) as { key: string };
            throw new IssueError(`${blocker.key} already waits on this issue in ${project}; that would make a loop`);
        }
        this.db.run('INSERT OR IGNORE INTO issue_deps (issue_id, blocked_by_id) VALUES (?, ?)', [id, blockerId]);
    }

    /** `key` cannot start until `blockerKey` is done. Refuses dependency loops. */
    addBlocker(project: string, key: string, blockerKey: string): Issue {
        writeTx(this.db, () => this.addBlockerById(project, this.idOf(project, key), this.idOf(project, blockerKey)));
        return this.require(project, key);
    }

    removeBlocker(project: string, key: string, blockerKey: string): Issue {
        this.db.run('DELETE FROM issue_deps WHERE issue_id = ? AND blocked_by_id = ?', [
            this.idOf(project, key),
            this.idOf(project, blockerKey),
        ]);
        return this.require(project, key);
    }

    /** Blockers of `key` that are not done or cancelled yet. */
    openBlockers(project: string, key: string): string[] {
        const rows = this.db
            .query(
                `SELECT b.key FROM issue_deps d JOIN issues b ON b.id = d.blocked_by_id
                 WHERE d.issue_id = ? AND b.status NOT IN ('done','cancelled') ORDER BY b.key`
            )
            .all(this.idOf(project, key)) as { key: string }[];
        return rows.map((r) => r.key);
    }

    comment(
        project: string,
        key: string,
        input: { author: string; body: string; authorKind?: Comment['authorKind']; runId?: number | null }
    ): Comment {
        const body = input.body.trim();
        if (!body) throw new IssueError('a comment needs text');
        const id = this.idOf(project, key);
        const now = nowIso();
        const result = this.db.run(
            'INSERT INTO comments (issue_id, author, author_kind, body, run_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
            [id, input.author, input.authorKind ?? 'human', body, input.runId ?? null, now]
        );
        this.db.run('UPDATE issues SET updated_at = ? WHERE id = ?', [now, id]);
        this.emit({ type: 'issue.commented', project, key, author: input.author, body });
        return {
            id: Number(result.lastInsertRowid),
            author: input.author,
            authorKind: input.authorKind ?? 'human',
            body,
            runId: input.runId ?? null,
            createdAt: now,
        };
    }

    comments(project: string, key: string): Comment[] {
        const rows = this.db
            .query(
                'SELECT id, author, author_kind, body, run_id, created_at FROM comments WHERE issue_id = ? ORDER BY id'
            )
            .all(this.idOf(project, key)) as {
            id: number;
            author: string;
            author_kind: Comment['authorKind'];
            body: string;
            run_id: number | null;
            created_at: string;
        }[];
        return rows.map((r) => ({
            id: r.id,
            author: r.author,
            authorKind: r.author_kind,
            body: r.body,
            runId: r.run_id,
            createdAt: r.created_at,
        }));
    }

    /**
     * Issues ready to start, best first: status todo, not checked out (or the
     * lock is stale), every blocker done or cancelled. Ordered by priority,
     * then plan position.
     */
    ready(project: string, opts: { assignee?: string; isStale?: (owner: string | null) => boolean } = {}): Issue[] {
        const isStale = opts.isStale ?? lockIsStale;
        const rows = this.db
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

    /**
     * Check an issue out to `owner`: one owner at a time. Takes over a stale
     * lock. Moves the issue to in_progress. Returns null if someone else has it.
     */
    checkout(
        project: string,
        key: string,
        owner: string,
        isStale: (owner: string | null) => boolean = lockIsStale
    ): Issue | null {
        const result = writeTx(this.db, () => {
            const issue = this.require(project, key);
            if (CLOSED_STATUSES.includes(issue.status)) throw new IssueError(`${key} is ${issue.status}`);
            if (issue.lockedBy && issue.lockedBy !== owner && !isStale(issue.lockedBy)) return null;
            const now = nowIso();
            this.db.run(
                "UPDATE issues SET locked_by = ?, locked_at = ?, status = 'in_progress', updated_at = ? WHERE id = ?",
                [owner, now, now, issue.id]
            );
            return { before: issue, after: this.require(project, key) };
        });
        if (!result) return null;
        if (result.before.status !== 'in_progress') {
            this.emit({ type: 'issue.status_changed', project, key, from: result.before.status, to: 'in_progress' });
        }
        return result.after;
    }

    /**
     * Atomically pick the best ready issue and check it out. Two schedulers
     * calling this at the same time never get the same issue.
     */
    claimNext(
        project: string,
        owner: string,
        opts: { assignee?: string; isStale?: (owner: string | null) => boolean } = {}
    ): Issue | null {
        const result = writeTx(this.db, () => {
            const next = this.ready(project, opts)[0];
            if (!next) return null;
            const now = nowIso();
            this.db.run(
                "UPDATE issues SET locked_by = ?, locked_at = ?, status = 'in_progress', updated_at = ? WHERE id = ?",
                [owner, now, now, next.id]
            );
            return { before: next, after: this.require(project, next.key) };
        });
        if (!result) return null;
        this.emit({
            type: 'issue.status_changed',
            project,
            key: result.after.key,
            from: result.before.status,
            to: 'in_progress',
        });
        return result.after;
    }

    /** Give up the checkout (only the owner can). Optionally move the issue to another status. */
    release(project: string, key: string, owner: string, status?: IssueStatus): Issue {
        const issue = this.require(project, key);
        if (issue.lockedBy && issue.lockedBy !== owner)
            throw new IssueError(`${key} is checked out by ${issue.lockedBy}, not ${owner}`);
        this.db.run('UPDATE issues SET locked_by = NULL, locked_at = NULL, updated_at = ? WHERE id = ?', [
            nowIso(),
            issue.id,
        ]);
        return status && status !== issue.status ? this.setStatus(project, key, status) : this.require(project, key);
    }

    /** Count of issues per status for a project (board column headers). */
    counts(project: string): Record<IssueStatus, number> {
        const out = Object.fromEntries(ISSUE_STATUSES.map((s) => [s, 0])) as Record<IssueStatus, number>;
        const rows = this.db
            .query('SELECT status, COUNT(*) AS n FROM issues WHERE project = ? GROUP BY status')
            .all(project) as {
            status: IssueStatus;
            n: number;
        }[];
        for (const row of rows) out[row.status] = row.n;
        return out;
    }
}
