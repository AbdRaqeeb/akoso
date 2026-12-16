/** Conflict resolution in a task's worktree: status, files and the workflow service. */

import type { ResolvedProject } from '@akoso/config';
import type { Database } from '@akoso/db';
import type { EventBus } from './events';

export type ConflictResolution = 'ours' | 'theirs' | 'content' | 'delete';

export interface ConflictStatusFile {
    path: string;
    markers: number;
    resolved: boolean;
}

export interface ConflictStatus {
    project: string;
    task: string;
    base: string;
    branch: string | null;
    worktree: string;
    merging: boolean;
    files: ConflictStatusFile[];
    resolved: string[];
    predicted: string[];
    dirty: string;
    base_dirty: boolean;
    /** Set by finish/start-clean: the merge was committed and the run updated. */
    finished?: boolean;
    /** Set by start when the base merged with no conflicts. */
    clean?: boolean;
    /** Commit created by finish, when a merge was in progress. */
    commit?: string | null;
}

export interface ConflictFileDetail {
    path: string;
    /** The task branch's version; null if the task deleted it. */
    ours: string | null;
    /** The base's version; null if the base deleted it. */
    theirs: string | null;
    /** The common ancestor's version; null if the file is new on one side. */
    ancestor: string | null;
    /** The working copy with markers; null when missing or binary. */
    working: string | null;
    markers: number;
    binary: boolean;
    too_big: boolean;
}

export interface ConflictContext {
    db: Database;
    project: ResolvedProject;
    /** Project run root: `<runsRoot>/<project>`. Default `<data>/runs/<project>`. */
    runsRoot?: string;
    bus?: EventBus;
    /** User id responsible for a mutation. */
    actor?: string;
}

export interface ConflictService {
    status(task: string): ConflictStatus;
    start(task: string): ConflictStatus;
    file(task: string, path: string): ConflictFileDetail;
    resolve(task: string, path: string, resolution: ConflictResolution, content?: string): ConflictStatus;
    finish(task: string, message?: string): ConflictStatus;
    abort(task: string): ConflictStatus;
}
