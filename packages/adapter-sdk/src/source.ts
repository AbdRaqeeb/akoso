/**
 * Task source adapters import tasks from somewhere else into Alákòóso's
 * issues: a markdown plan (docs/PLAN.md), a folder of files, GitHub issues,
 * and later Linear or Jira. Native issues need no source.
 */

export interface SourceTask {
    /** Stable human id, e.g. M1.9 or 42. Becomes the issue key. */
    key: string;
    title: string;
    body: string;
    acceptance: string[];
    done: boolean;
    blocked: boolean;
    /** Order within the source, used for "next task". */
    position: number;
    /** Where it came from: file:line or a URL. */
    ref?: string;
    labels?: string[];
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
    /** Write completion back (tick a checkbox, close an issue). Optional: read-only sources skip it. */
    markDone?(ctx: SourceContext, key: string): Promise<void>;
}

export function defineSource(spec: Omit<TaskSourceAdapter, 'kind'>): TaskSourceAdapter {
    return { kind: 'source', ...spec };
}
