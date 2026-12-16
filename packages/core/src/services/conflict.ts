/**
 * Resolve a task branch's conflicts with the base from the dashboard, inside
 * the task's own worktree (never the main checkout):
 *
 *   status   whether a merge is in progress, unmerged files, markers, predicted conflicts
 *   start    merge the base into the branch without committing, recording the file list
 *   file     ancestor / ours (task) / theirs (base) / working copy with markers
 *   resolve  keep ours / theirs / save content / delete, then stage
 *   finish   refuse unmerged paths or markers, commit, mark the run resolved and unblock it
 *   abort    git merge --abort
 *
 * Afterwards the branch already contains the base, so its squash merge is clean.
 */

import { join } from 'node:path';
import {
    abortMerge,
    assertTaskWorktree,
    conflictFile,
    conflictMarkerCount,
    finishResolve,
    git,
    isClean,
    isMerging,
    predictConflicts,
    resolveConflict,
    startResolve,
    unmergedFiles,
} from '@akoso/git';
import { appError, dataDir, nowIso, pidAlive, readJson, slug, writeJsonAtomic } from '@akoso/shared';
import { newRunRepository } from '../repositories/run';
import type {
    ConflictContext,
    ConflictFileDetail,
    ConflictResolution,
    ConflictService,
    ConflictStatus,
    ConflictStatusFile,
} from '../types/conflict';
import type { RunState } from '../types/pipeline';
import type { Run } from '../types/run';
import { newIssueServiceFromDb } from './issue';
import { ACTIVE_STATES, worktreeFor } from './pipeline';
import { appendEvent } from './run';

interface ConflictRecord {
    files?: string[];
    started?: string;
}

interface ResolvedContext {
    run: Run;
    worktree: string;
    base: string;
    dir: string;
}

function recordPath(dir: string): string {
    return join(dir, 'conflicts.json');
}

function readRecord(dir: string): { files: string[]; started?: string } {
    const record = readJson<ConflictRecord>(recordPath(dir), {});
    return {
        files: Array.isArray(record.files)
            ? record.files.filter((path): path is string => typeof path === 'string')
            : [],
        ...(typeof record.started === 'string' ? { started: record.started } : {}),
    };
}

function runDir(input: ConflictContext, run: Run, task: string): string {
    if (run.artifactDir) return run.artifactDir;
    const root = input.runsRoot ?? join(dataDir(), 'runs', input.project.project);
    return join(root, slug(task), String(run.id));
}

function resolveContext(input: ConflictContext, task: string): ResolvedContext {
    if (!task) throw appError('conflict/invalid', 'task is required');
    const runs = newRunRepository({ DB: input.db });
    const run = runs.list({ project: input.project.project, task, limit: 1 })[0];
    if (!run) throw appError('conflict/not-found', `no run record for ${input.project.project} ${task}`);
    const worktree = run.worktree || worktreeFor(input.project, task);
    assertTaskWorktree(input.project.repo, worktree);
    if (ACTIVE_STATES.includes(run.state as RunState) && pidAlive(Number(run.data.pid))) {
        throw appError('conflict/conflict', `${task} is running (${run.state}); stop it first`);
    }
    const recordedBase = typeof run.data.base_branch === 'string' ? run.data.base_branch : '';
    const base = recordedBase || input.project.base_branch || 'main';
    return { run, worktree, base, dir: runDir(input, run, task) };
}

function emit(dir: string, text: string, kind: 'log' | 'warn' = 'log'): void {
    appendEvent(dir, { actor: 'dashboard', kind, text });
}

function statusFor(input: ConflictContext, task: string, resolved?: ResolvedContext): ConflictStatus {
    const c = resolved ?? resolveContext(input, task);
    const merging = isMerging(c.worktree);
    const unmerged = merging ? unmergedFiles(c.worktree) : [];
    const record = readRecord(c.dir);
    const files: ConflictStatusFile[] = unmerged.map((path) => ({
        path,
        markers: conflictMarkerCount(c.worktree, path),
        resolved: false,
    }));
    const done = merging ? record.files.filter((path) => !unmerged.includes(path)) : [];
    const dirty = merging ? '' : git(c.worktree, 'status', '--porcelain').stdout.trim();
    const predicted = merging ? [] : predictConflicts(input.project.repo, c.base, c.run.branch ?? '');
    const baseDirty = !isClean(input.project.repo).clean;
    return {
        project: input.project.project,
        task,
        base: c.base,
        branch: c.run.branch ?? null,
        worktree: c.worktree,
        merging,
        files,
        resolved: done,
        predicted,
        dirty,
        base_dirty: baseDirty,
    };
}

function startFor(input: ConflictContext, task: string): ConflictStatus {
    const c = resolveContext(input, task);
    if (isMerging(c.worktree)) return statusFor(input, task, c);
    const branch = c.run.branch ?? '';
    const cleanMessage = `merge ${c.base} into ${branch}`.trim();
    startResolve(c.worktree, c.base, `wip(${task}): uncommitted work before resolving conflicts`, cleanMessage);
    const unmerged = unmergedFiles(c.worktree);
    writeJsonAtomic(recordPath(c.dir), { files: unmerged, started: nowIso() });
    emit(c.dir, `merging ${c.base} into the branch: ${unmerged.length} conflicted file(s)`);
    if (!unmerged.length) {
        const result = finishFor(input, task, cleanMessage, c);
        result.clean = true;
        return result;
    }
    return statusFor(input, task, c);
}

function fileFor(input: ConflictContext, task: string, path: string): ConflictFileDetail {
    const c = resolveContext(input, task);
    const file = conflictFile(c.worktree, path);
    return {
        path: file.path,
        ours: file.ours,
        theirs: file.theirs,
        ancestor: file.ancestor,
        working: file.working,
        markers: file.markers,
        binary: file.binary,
        too_big: file.too_big,
    };
}

function resolveFor(
    input: ConflictContext,
    task: string,
    path: string,
    resolution: ConflictResolution,
    content?: string
): ConflictStatus {
    const c = resolveContext(input, task);
    resolveConflict(c.worktree, path, resolution, content);
    return statusFor(input, task, c);
}

function finishFor(
    input: ConflictContext,
    task: string,
    message: string | undefined,
    resolved?: ResolvedContext
): ConflictStatus {
    const c = resolved ?? resolveContext(input, task);
    let commit: string | null = null;
    if (isMerging(c.worktree)) {
        const branch = c.run.branch ?? '';
        const text = message?.trim() || `merge ${c.base} into ${branch} (resolved in dashboard)`;
        commit = finishResolve(c.worktree, text);
    }
    newRunRepository({ DB: input.db }).update(c.run.id, {
        state: 'needs-human',
        step: 'merge conflict resolved',
        data: {
            error: null,
            error_kind: null,
            issues: null,
            merge_failures: 0,
            gave_up: null,
            gave_up_reason: null,
            gave_up_at: null,
            retry_after: null,
            requeue_count: 0,
        },
    });
    const issues = newIssueServiceFromDb({ DB: input.db, bus: input.bus });
    const issue = issues.get(input.project.project, task);
    if (issue?.status === 'blocked') {
        issues.update(
            input.project.project,
            task,
            { status: 'todo', blockedReason: null, blockedAt: null },
            input.actor
        );
    } else if (issue && (issue.blockedReason || issue.blockedAt)) {
        issues.update(input.project.project, task, { blockedReason: null, blockedAt: null }, input.actor);
    }
    emit(c.dir, `conflicts resolved; branch now contains ${c.base}`);
    const out = statusFor(input, task, c);
    out.finished = true;
    out.commit = commit;
    return out;
}

function abortFor(input: ConflictContext, task: string): ConflictStatus {
    const c = resolveContext(input, task);
    if (isMerging(c.worktree)) {
        abortMerge(c.worktree);
        emit(c.dir, 'conflict resolution aborted');
    }
    return statusFor(input, task, c);
}

/** Workflow over git conflict primitives for one project, backed by the latest run for a task. */
export function newConflictService(input: ConflictContext): ConflictService {
    return {
        status: (task) => statusFor(input, task),
        start: (task) => startFor(input, task),
        file: (task, path) => fileFor(input, task, path),
        resolve: (task, path, resolution, content) => resolveFor(input, task, path, resolution, content),
        finish: (task, message) => finishFor(input, task, message),
        abort: (task) => abortFor(input, task),
    };
}
