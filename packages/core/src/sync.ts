/**
 * Sync a task source (PLAN.md, a folder, GitHub) into native issues, and
 * write completion back.
 *
 * Rules:
 * - New source tasks become issues with the source's id as key.
 * - Title, body, acceptance and order follow the source.
 * - Status follows the source only when the source's own state changed since
 *   the last sync (stored in issues.source_state). So ticking a box in
 *   PLAN.md closes the issue, but a source that still says "open" never
 *   reopens an issue someone closed or moved on the board.
 * - Tasks that disappear from the source are left alone (never deleted).
 */

import type { SourceContext, SourceTask, SourceTaskState, TaskSourceAdapter } from '@alakoso/adapter-sdk';
import { type Database, type IssueStatus, writeTx } from '@alakoso/db';
import { CLOSED_STATUSES, type Issue, type Issues } from './issues';

export interface SyncResult {
    source: string;
    created: string[];
    updated: string[];
    /** Issues whose status changed because the source changed, as "KEY from->to". */
    moved: string[];
    /** Keys found in the source that clash with an issue from another source. */
    skipped: string[];
}

function statusFor(state: SourceTaskState, current: Issue | null): IssueStatus | null {
    switch (state) {
        case 'done':
            return 'done';
        case 'cancelled':
            return 'cancelled';
        case 'blocked':
            return current && (CLOSED_STATUSES.includes(current.status) || current.lockedBy) ? null : 'blocked';
        case 'open':
            // Reopened in the source (box unticked, unblocked): back to todo,
            // unless an agent is working on it right now.
            if (!current) return 'todo';
            if (current.lockedBy) return null;
            return ['done', 'cancelled', 'blocked'].includes(current.status) ? 'todo' : null;
    }
}

export async function syncSource(
    db: Database,
    issues: Issues,
    project: string,
    adapter: TaskSourceAdapter,
    ctx: SourceContext
): Promise<SyncResult> {
    const tasks: SourceTask[] = await adapter.load(ctx);
    const result: SyncResult = { source: adapter.id, created: [], updated: [], moved: [], skipped: [] };
    const sourceStates = new Map<string, string | null>(
        (
            db
                .query('SELECT key, source_state FROM issues WHERE project = ? AND source = ?')
                .all(project, adapter.id) as {
                key: string;
                source_state: string | null;
            }[]
        ).map((r) => [r.key, r.source_state])
    );
    const seen = new Set<string>();
    for (const task of tasks) {
        if (seen.has(task.key)) continue; // a key listed twice: the first one wins
        seen.add(task.key);
        const current = issues.get(project, task.key);
        if (current && current.source !== adapter.id) {
            result.skipped.push(task.key);
            continue;
        }
        if (!current) {
            issues.create({
                project,
                key: task.key,
                title: task.title,
                body: task.body,
                acceptance: task.acceptance,
                labels: task.labels,
                status: statusFor(task.state, null) ?? 'todo',
                source: adapter.id,
                sourceRef: task.ref ?? null,
                position: task.position,
            });
            db.run('UPDATE issues SET source_state = ? WHERE project = ? AND key = ?', [task.state, project, task.key]);
            result.created.push(task.key);
            continue;
        }
        const changed =
            current.title !== task.title ||
            current.body !== task.body ||
            JSON.stringify(current.acceptance) !== JSON.stringify(task.acceptance) ||
            current.position !== task.position ||
            (current.sourceRef ?? null) !== (task.ref ?? null);
        if (changed) {
            issues.update(project, task.key, {
                title: task.title,
                body: task.body,
                acceptance: task.acceptance,
                position: task.position,
                sourceRef: task.ref ?? null,
            });
            result.updated.push(task.key);
        }
        const previous = sourceStates.get(task.key) ?? null;
        if (previous !== task.state) {
            const target = statusFor(task.state, current);
            if (target && target !== current.status) {
                issues.setStatus(project, task.key, target);
                result.moved.push(`${task.key} ${current.status}->${target}`);
            }
            db.run('UPDATE issues SET source_state = ? WHERE project = ? AND key = ?', [task.state, project, task.key]);
        }
    }
    return result;
}

/**
 * Write an issue's completion back to its source (tick the box, close the
 * GitHub issue). Returns true if the source changed. Native issues and
 * sources without write-back return false.
 */
export async function writeBackDone(
    db: Database,
    issue: Issue,
    adapter: TaskSourceAdapter | undefined,
    ctx: SourceContext
): Promise<boolean> {
    if (!adapter || issue.source !== adapter.id || !adapter.markDone) return false;
    const changed = await adapter.markDone(ctx, { key: issue.key, ref: issue.sourceRef ?? undefined });
    // The source now says done; record it so the next sync does not see a change.
    writeTx(db, () => {
        db.run("UPDATE issues SET source_state = 'done' WHERE project = ? AND key = ?", [issue.project, issue.key]);
    });
    return changed;
}
