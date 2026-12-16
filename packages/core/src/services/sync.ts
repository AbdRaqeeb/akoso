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

import type { SourceContext, SourceTask, SourceTaskState, TaskSourceAdapter } from '@akoso/adapter-sdk';
import type { Database, IssueStatus } from '@akoso/db';
import { newIssueRepository } from '../repositories/issue';
import { newRunRepository } from '../repositories/run';
import { CLOSED_STATUSES, type Issue, type IssueService } from '../types/issue';

export interface SyncResult {
    source: string;
    created: string[];
    updated: string[];
    /** Issues whose status changed because the source changed, as "KEY from->to". */
    moved: string[];
    /** Keys found in the source that clash with an issue from another source. */
    skipped: string[];
    /** Human replies imported from the source for waiting runs, as "KEY: author". */
    replies: string[];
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
    issues: IssueService,
    project: string,
    adapter: TaskSourceAdapter,
    ctx: SourceContext
): Promise<SyncResult> {
    void db;
    const tasks: SourceTask[] = await adapter.load(ctx);
    const result: SyncResult = { source: adapter.id, created: [], updated: [], moved: [], skipped: [], replies: [] };
    const sourceStates = new Map<string, string | null>(
        issues.sourceStates(project, adapter.id).map((r) => [r.key, r.state])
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
            issues.setSourceState(project, task.key, task.state);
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
            issues.setSourceState(project, task.key, task.state);
        }
    }
    if (adapter.loadComments) {
        const runs = newRunRepository({ DB: db });
        for (const key of seen) {
            const issue = issues.get(project, key);
            if (!issue || issue.source !== adapter.id) continue;
            const run = runs.list({ project, task: key, limit: 1 })[0];
            if (run?.state !== 'waiting') continue;
            const task = tasks.find((item) => item.key === key);
            if (!task) continue;
            const questionAt = typeof run.data.question_at === 'string' ? run.data.question_at : '';
            const existing = issues.comments(project, key);
            const comments = await adapter.loadComments(ctx, task);
            for (const reply of comments) {
                const body = (reply.body ?? '').trim();
                if (!body) continue;
                if (questionAt) {
                    const at = reply.createdAt ? Date.parse(reply.createdAt) : Number.NaN;
                    const questionTime = Date.parse(questionAt);
                    if (Number.isFinite(at) && Number.isFinite(questionTime) && at <= questionTime) continue;
                }
                const author = reply.author?.trim() || adapter.id;
                if (existing.some((c) => c.authorKind === 'human' && c.author === author && c.body.trim() === body)) {
                    continue;
                }
                const made = issues.comment(project, key, { author, authorKind: 'human', body });
                existing.push(made);
                result.replies.push(`${key}: ${author}`);
            }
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
    newIssueRepository({ DB: db }).setSourceState(issue.project, issue.key, 'done');
    return changed;
}
