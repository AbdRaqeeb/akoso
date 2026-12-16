/**
 * Task source adapters import tasks from somewhere else into Akoso's
 * issues: a markdown plan (docs/PLAN.md), a folder of files, GitHub issues,
 * and later Linear or Jira. Native issues need no source.
 */

export type SourceTaskState = 'open' | 'done' | 'blocked' | 'cancelled';

export interface SourceTask {
    /** Stable human id, e.g. M1.9 or 42. Becomes the issue key. */
    key: string;
    title: string;
    body: string;
    acceptance: string[];
    /** open: still to do. blocked: marked blocked in the source. cancelled: dropped (e.g. struck through). */
    state: SourceTaskState;
    /** Order within the source, used for "next task". */
    position: number;
    /** Where it came from: file:line or a URL. */
    ref?: string;
    labels?: string[];
}

export interface SourceComment {
    /** Stable id from the source, when it has one. */
    id?: string;
    author: string;
    body: string;
    /** ISO timestamp from the source (used to ignore comments older than a question). */
    createdAt?: string;
}

export interface SourceContext {
    /** Absolute path of the project's main checkout. */
    repo: string;
    /** This source's settings from the project config. */
    options: Record<string, unknown>;
}

export interface TaskSourceAdapter {
    kind: 'source';
    id: string;
    displayName: string;
    load(ctx: SourceContext): Promise<SourceTask[]>;
    /**
     * Write completion back (tick a checkbox, close an issue). Returns true if
     * the source changed. Optional: read-only sources leave it out.
     */
    markDone?(ctx: SourceContext, task: Pick<SourceTask, 'key' | 'ref'>): Promise<boolean>;
    /**
     * Read comments/replies on a source task. Optional: sync only calls it for
     * runs waiting on a question, so a person replying at the source resumes it.
     */
    loadComments?(ctx: SourceContext, task: Pick<SourceTask, 'key' | 'ref'>): Promise<SourceComment[]>;
}

export function defineSource(spec: Omit<TaskSourceAdapter, 'kind'>): TaskSourceAdapter {
    return { kind: 'source', ...spec };
}
