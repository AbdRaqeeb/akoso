/**
 * The in-process scheduler (ported from Agent Room's async_loop.py):
 * per project it recovers orphaned runs, detects stalled lanes, rotates models
 * on transient failures, requeues failures, merges one passed run at a time,
 * and fills verifier and builder pools. Each lane is a promise with its own
 * AbortController; git calls are synchronous, so lanes never interleave them.
 */

import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentRole } from '@alakoso/adapter-sdk';
import { branchExists, branchFor, git, pushFastForward, worktreeExists } from '@alakoso/git';
import { dataDir, newestMtime, nowIso, parseIso, pidAlive } from '@alakoso/shared';
import { type Issue, Issues, lockIsStale } from './issues';
import {
    ACTIVE_STATES,
    ISSUE_STATUS_FOR,
    isTransient,
    mergeTask,
    type PipelineContext,
    PipelineError,
    type RunState,
    type RunTaskOptions,
    runTask,
    verifyTask,
    worktreeFor,
} from './pipeline/task';
import { type Run, Runs } from './runs';

export interface SchedulerOptions {
    intervalMs?: number;
    /** Stop when there is no work left instead of looping forever. */
    once?: boolean;
    /** A lane with no writes in its run folder and no recent start is stalled. Default 20 min. */
    stallMs?: number;
    /** Clock in milliseconds (tests can advance it). */
    now?: () => number | Date;
}

type LaneKind = 'builder' | 'verifier' | 'merge';
type Overrides = NonNullable<RunTaskOptions['overrides']>;

interface Lane {
    kind: LaneKind;
    task: string;
    controller: AbortController;
    startedAt: number;
    stalled: boolean;
    /** Settles when the lane's work has finished (never rejects). */
    done?: Promise<void>;
}

interface Completion {
    kind: LaneKind;
    task: string;
    run?: Run;
    error?: string;
    errorKind?: string;
    stalled: boolean;
}

const RUNS_ROLES: AgentRole[] = ['builder', 'verifier', 'researcher'];
const FIFTEEN_MINUTES = 15 * 60 * 1000;
const TWO_MINUTES = 2 * 60 * 1000;

const runsRootOf = (ctx: PipelineContext) => ctx.runsRoot ?? join(dataDir(), 'runs', ctx.project.project);

function latestRuns(ctx: PipelineContext): Run[] {
    const runs = new Runs(ctx.db);
    const tasks = ctx.db
        .query('SELECT DISTINCT task FROM runs WHERE project = ? ORDER BY task')
        .all(ctx.project.project) as { task: string }[];
    const out: Run[] = [];
    for (const { task } of tasks) {
        const run = runs.list({ project: ctx.project.project, task, limit: 1 })[0];
        if (run) out.push(run);
    }
    return out;
}

function latestRunFor(ctx: PipelineContext, task: string): Run | undefined {
    return new Runs(ctx.db).list({ project: ctx.project.project, task, limit: 1 })[0];
}

function retryReady(run: Run, nowMs: number): boolean {
    const value = run.data.retry_after;
    const retryAt = parseIso(typeof value === 'string' ? value : null);
    return retryAt === null || retryAt * 1000 <= nowMs;
}

function overridesOf(run: Run): Overrides | undefined {
    const value = run.data.overrides;
    return value && typeof value === 'object' ? (value as Overrides) : undefined;
}

function runActivityPaths(run: Run | undefined): string[] {
    if (!run?.artifactDir) return [];
    const dir = run.artifactDir;
    const paths = ['events.ndjson', 'builder.log', 'verifier.log', 'researcher.log', 'verify.md'].map((name) =>
        join(dir, name)
    );
    for (const folder of [dir, join(dir, 'checks')]) {
        try {
            for (const entry of readdirSync(folder, { withFileTypes: true })) {
                if (entry.isFile()) paths.push(join(folder, entry.name));
            }
        } catch {
            /* the folder may not exist yet */
        }
    }
    return paths;
}

function compareOldest(a: Run, b: Run): number {
    return a.updatedAt.localeCompare(b.updatedAt) || a.id - b.id;
}

/** Schedules one project's tasks in this process. */
export class Scheduler {
    private readonly intervalMs: number;
    private readonly once: boolean;
    private readonly stallMs: number;
    private readonly clock: () => number | Date;
    private readonly lanes = new Map<string, Lane>();
    private completions: Completion[] = [];
    private lastPushAt: number | undefined;
    private stopped = false;
    private sleeping: { timer: ReturnType<typeof setTimeout>; resolve: () => void } | undefined;

    constructor(
        private readonly load: () => PipelineContext,
        opts: SchedulerOptions = {}
    ) {
        this.intervalMs = opts.intervalMs ?? 2000;
        this.once = opts.once ?? false;
        this.stallMs = opts.stallMs ?? 20 * 60 * 1000;
        this.clock = opts.now ?? (() => Date.now());
    }

    private nowMs(): number {
        const value = this.clock();
        return value instanceof Date ? value.getTime() : value;
    }

    private wake(): void {
        if (!this.sleeping) return;
        clearTimeout(this.sleeping.timer);
        const resolve = this.sleeping.resolve;
        this.sleeping = undefined;
        resolve();
    }

    private wait(ms: number): Promise<void> {
        if (this.stopped) return Promise.resolve();
        return new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
                if (this.sleeping?.timer === timer) this.sleeping = undefined;
                resolve();
            }, ms);
            this.sleeping = { timer, resolve };
        });
    }

    /** Abort every running lane and stop the loop. */
    stop(): void {
        this.stopped = true;
        for (const lane of this.lanes.values()) lane.controller.abort();
        this.wake();
    }

    /** Run ticks until stop(), or until there is nothing left to do when `once` is set. */
    async run(): Promise<void> {
        while (!this.stopped) {
            const did = await this.tick();
            if (this.stopped) break;
            if (this.once) {
                if (!did && this.lanes.size === 0 && this.completions.length === 0) break;
                if (!did) await this.wait(this.intervalMs);
            } else if (!did) {
                await this.wait(this.intervalMs);
            }
        }
    }

    /** Do one pass over recovery, stalls, finished lanes, requeue, merge, verifiers, builders and push. */
    async tick(): Promise<boolean> {
        if (this.stopped) return false;
        const ctx = this.load();
        const nowMs = this.nowMs();
        let did = false;
        const recovered = this.recover(ctx);
        if (recovered.size) did = true;
        const skip = new Set(recovered);

        if (this.checkStalls(ctx, nowMs)) did = true;

        if (this.completions.length) {
            const done = this.completions.splice(0);
            did = true;
            for (const item of done) {
                skip.add(item.task);
                if (this.stopped) break;
                if (this.applyCompletion(ctx, item)) did = true;
            }
        }

        if (this.autoRequeue(ctx, nowMs)) did = true;
        if (await this.mergeOne(ctx, skip)) did = true;
        if (this.fillVerifiers(ctx, nowMs, skip)) did = true;
        if (this.fillBuilders(ctx, nowMs, skip)) did = true;
        if (await this.maybePush(ctx, nowMs)) did = true;
        return did;
    }

    private recover(ctx: PipelineContext): Set<string> {
        const recovered = new Set<string>();
        for (const run of latestRuns(ctx)) {
            const state = run.state as RunState;
            if (!ACTIVE_STATES.includes(state) || state === 'fixing' || state === 'queued') continue;
            if (this.lanes.has(run.task)) continue;
            const pid = Number(run.data.pid);
            if (pid !== process.pid && pidAlive(pid)) continue;
            if (state === 'merging') {
                const lock = join(runsRootOf(ctx), 'merge.lock');
                if (existsSync(lock)) {
                    git(ctx.project.repo, 'reset', '--hard', 'HEAD');
                    rmSync(lock, { force: true });
                }
                this.updateRun(
                    ctx,
                    run,
                    'passed',
                    'ready to merge (recovered after restart)',
                    { error: null },
                    { finished: false }
                );
            } else if (state === 'verifying') {
                this.updateRun(
                    ctx,
                    run,
                    'built',
                    'awaiting verifier (recovered after restart)',
                    {},
                    { finished: false }
                );
            } else {
                const worktree = run.worktree || worktreeFor(ctx.project, run.task);
                if (worktreeExists(ctx.project.repo, worktree)) {
                    this.updateRun(
                        ctx,
                        run,
                        'fixing',
                        'recovered after restart',
                        {
                            verdict: 'FAIL',
                            issues: 'The agent process was interrupted by a restart. Inspect the worktree, keep useful work, finish the task, run the checks and commit.',
                            error: null,
                        },
                        { finished: false }
                    );
                } else {
                    const updated = this.updateRun(
                        ctx,
                        run,
                        'failed',
                        'interrupted; no worktree',
                        { error: 'interrupted by a restart with no worktree' },
                        { finished: true }
                    );
                    this.say(ctx, updated, 'Interrupted by a restart with no worktree.');
                }
            }
            recovered.add(run.task);
        }
        return recovered;
    }

    private checkStalls(ctx: PipelineContext, nowMs: number): boolean {
        let did = false;
        for (const lane of [...this.lanes.values()]) {
            if (lane.stalled) continue;
            const run = latestRunFor(ctx, lane.task);
            const lastActivity = Math.max(lane.startedAt, newestMtime(runActivityPaths(run)));
            if (nowMs - lastActivity > this.stallMs) {
                lane.stalled = true;
                lane.controller.abort();
                did = true;
            }
        }
        return did;
    }

    private applyCompletion(ctx: PipelineContext, done: Completion): boolean {
        const latest = latestRunFor(ctx, done.task) ?? done.run;
        if (!latest) return false;
        if (done.kind === 'builder') {
            if (done.stalled) {
                this.failBuild(ctx, latest, 'no activity for 20 minutes');
                return true;
            }
            if (latest.state === 'failed') {
                const reason = String(latest.data.error ?? done.error ?? 'builder exited without finishing');
                this.failBuild(ctx, latest, reason);
                return true;
            }
        } else if (done.kind === 'verifier') {
            if (done.stalled) {
                this.failVerify(ctx, latest, 'no activity for 20 minutes');
                return true;
            }
            if (latest.state === 'failed') {
                const reason = String(latest.data.error ?? done.error ?? 'verifier exited without finishing');
                this.failVerify(ctx, latest, reason);
                return true;
            }
        } else if (done.kind === 'merge') {
            if (done.error && latest.state === 'passed' && !/another merge/i.test(done.error)) {
                const updated = this.updateRun(
                    ctx,
                    latest,
                    'needs-human',
                    'merge failed',
                    { error: done.error.slice(0, 3000) },
                    { finished: true }
                );
                this.say(ctx, updated, `The merge failed and needs a person.\n\n${done.error.slice(-1500)}`);
                return true;
            }
            if (done.stalled) return true;
        }
        return false;
    }

    private failBuild(ctx: PipelineContext, run: Run, reason: string): void {
        if (isTransient({ data: { ...run.data, error: reason } })) {
            const candidate = this.nextFallback(ctx, run);
            if (candidate) {
                this.updateRun(
                    ctx,
                    run,
                    'fixing',
                    `retry on ${candidate.model || candidate.runner}`,
                    {
                        issues: reason,
                        error: reason,
                        verdict: 'FAIL',
                        rotation: candidate.index,
                        overrides: candidate.overrides,
                        retry_after: null,
                    },
                    { finished: false }
                );
            } else {
                this.updateRun(
                    ctx,
                    run,
                    'fixing',
                    'waiting for model quota',
                    {
                        issues: reason,
                        error: reason,
                        verdict: 'FAIL',
                        rotation: null,
                        overrides: null,
                        retry_after: nowIso(new Date(this.nowMs() + FIFTEEN_MINUTES)),
                    },
                    { finished: false }
                );
            }
            return;
        }
        const attempts = Number(run.data.build_failures ?? 0) + 1;
        if (attempts <= 1) {
            this.updateRun(
                ctx,
                run,
                'fixing',
                'builder crashed',
                { issues: reason, error: reason, verdict: 'FAIL', build_failures: attempts },
                { finished: false }
            );
            return;
        }
        const updated = this.updateRun(
            ctx,
            run,
            'needs-human',
            'builder failed',
            { issues: reason, error: reason, build_failures: attempts },
            { finished: true }
        );
        this.say(ctx, updated, `The build failed and needs a person.\n\n${reason.slice(0, 2000)}`);
    }

    private failVerify(ctx: PipelineContext, run: Run, reason: string): void {
        if (isTransient({ data: { ...run.data, error: reason } })) {
            const candidate = this.nextFallback(ctx, run);
            if (candidate) {
                this.updateRun(
                    ctx,
                    run,
                    'built',
                    `awaiting verifier (${candidate.model || candidate.runner})`,
                    {
                        error: reason,
                        rotation: candidate.index,
                        overrides: candidate.overrides,
                        retry_after: null,
                    },
                    { finished: false }
                );
            } else {
                this.updateRun(
                    ctx,
                    run,
                    'built',
                    'waiting for model quota',
                    {
                        error: reason,
                        rotation: null,
                        overrides: null,
                        retry_after: nowIso(new Date(this.nowMs() + FIFTEEN_MINUTES)),
                    },
                    { finished: false }
                );
            }
            return;
        }
        const attempts = Number(run.data.verify_failures ?? 0) + 1;
        if (attempts <= 1) {
            this.updateRun(
                ctx,
                run,
                'built',
                'awaiting verifier (retry)',
                { error: reason, verify_failures: attempts },
                { finished: false }
            );
            return;
        }
        const updated = this.updateRun(
            ctx,
            run,
            'needs-human',
            'verifier failed',
            { error: reason, verify_failures: attempts },
            { finished: true }
        );
        this.say(ctx, updated, `The verifier failed and needs a person.\n\n${reason.slice(0, 2000)}`);
    }

    private nextFallback(
        ctx: PipelineContext,
        run: Run
    ): { index: number; runner: string; model: string; overrides: Overrides } | undefined {
        const fallbacks = ctx.project.fallbacks ?? [];
        const current = Number(run.data.rotation ?? -1);
        const index = (Number.isFinite(current) ? current : -1) + 1;
        const candidate = fallbacks[index];
        if (!candidate) return undefined;
        const overrides: Record<string, { runner: string; model: string }> = {};
        for (const role of RUNS_ROLES) {
            overrides[role] = { runner: candidate.runner, model: candidate.model ?? '' };
        }
        return {
            index,
            runner: candidate.runner,
            model: candidate.model ?? '',
            overrides: overrides as Overrides,
        };
    }

    private autoRequeue(ctx: PipelineContext, nowMs: number): boolean {
        let did = false;
        const limit = Number(ctx.project.limits.requeue_attempts ?? 0);
        const issues = new Issues(ctx.db, ctx.bus);
        const candidates = latestRuns(ctx)
            .filter((run) => run.state === 'needs-human' || run.state === 'failed')
            .sort(compareOldest);
        for (const run of candidates) {
            if (this.lanes.has(run.task) || run.data.gave_up) continue;
            const retryAt = parseIso(typeof run.data.retry_after === 'string' ? run.data.retry_after : null);
            if (retryAt !== null && retryAt * 1000 > nowMs) continue;
            const attempts = Number(run.data.requeue_count ?? 0);
            const worktree = run.worktree || worktreeFor(ctx.project, run.task);
            if (attempts < limit && worktreeExists(ctx.project.repo, worktree)) {
                const note = `Automatic retry ${attempts + 1}/${limit} after \`${run.state}\`. Read the findings, keep useful work, finish the task and commit.`;
                const previous = String(run.data.issues ?? run.data.error ?? '').trim();
                const issuesText = previous ? `${note}\n\n${previous}` : note;
                this.updateRun(
                    ctx,
                    run,
                    'fixing',
                    'requeued',
                    {
                        round: 0,
                        issues: issuesText,
                        verdict: 'FAIL',
                        error: null,
                        error_kind: null,
                        retry_after: null,
                        build_failures: 0,
                        verify_failures: 0,
                        merge_failures: 0,
                        integration_failures: 0,
                        requeue_count: attempts + 1,
                        priority: Number(run.data.priority ?? 0) + 1,
                        requeued_at: nowIso(new Date(nowMs)),
                    },
                    { finished: false }
                );
                did = true;
            } else {
                const runs = new Runs(ctx.db);
                runs.update(run.id, { data: { gave_up: true } });
                const issue = issues.get(ctx.project.project, run.task);
                if (issue && issue.status !== 'blocked' && issue.status !== 'done' && issue.status !== 'cancelled') {
                    issues.setStatus(ctx.project.project, run.task, 'blocked');
                }
                did = true;
            }
        }
        return did;
    }

    private issueLockedElsewhere(ctx: PipelineContext, key: string): boolean {
        const issue: Issue | null = new Issues(ctx.db, ctx.bus).get(ctx.project.project, key);
        return Boolean(issue?.lockedBy && !lockIsStale(issue.lockedBy));
    }

    private issueOpen(ctx: PipelineContext, key: string): boolean {
        const issue = new Issues(ctx.db, ctx.bus).get(ctx.project.project, key);
        return Boolean(issue && issue.status !== 'done' && issue.status !== 'cancelled');
    }

    private async mergeOne(ctx: PipelineContext, skip: Set<string>): Promise<boolean> {
        if (!ctx.project.limits.auto_merge) return false;
        if ([...this.lanes.values()].some((lane) => lane.kind === 'merge')) return false;
        const candidates = latestRuns(ctx)
            .filter(
                (run) =>
                    run.state === 'passed' &&
                    !this.lanes.has(run.task) &&
                    !skip.has(run.task) &&
                    this.issueOpen(ctx, run.task) &&
                    !this.issueLockedElsewhere(ctx, run.task)
            )
            .sort(compareOldest);
        const run = candidates[0];
        if (!run) return false;
        this.startLane(ctx, 'merge', run.task, (laneCtx) => mergeTask(laneCtx, run.task, { autoFix: true }));
        return true;
    }

    private fillVerifiers(ctx: PipelineContext, nowMs: number, skip: Set<string>): boolean {
        const capacity = Math.max(0, Number(ctx.project.limits.verifiers ?? 0));
        let free = capacity - [...this.lanes.values()].filter((lane) => lane.kind === 'verifier').length;
        if (free <= 0) return false;
        const candidates = latestRuns(ctx)
            .filter((run) => {
                if (run.state !== 'built' || this.lanes.has(run.task) || skip.has(run.task)) return false;
                if (!retryReady(run, nowMs) || this.issueLockedElsewhere(ctx, run.task)) return false;
                const worktree = run.worktree || worktreeFor(ctx.project, run.task);
                const branch = run.branch || branchFor(run.task);
                return worktreeExists(ctx.project.repo, worktree) && branchExists(ctx.project.repo, branch);
            })
            .sort(compareOldest);
        let did = false;
        for (const run of candidates) {
            if (free <= 0) break;
            const overrides = overridesOf(run);
            this.startLane(ctx, 'verifier', run.task, (laneCtx) => verifyTask(laneCtx, run.task, { overrides }));
            free--;
            did = true;
        }
        return did;
    }

    private fillBuilders(ctx: PipelineContext, nowMs: number, skip: Set<string>): boolean {
        const capacity = Math.max(0, Number(ctx.project.limits.builders ?? 0));
        let free = capacity - [...this.lanes.values()].filter((lane) => lane.kind === 'builder').length;
        if (free <= 0) return false;
        let did = false;
        const fixing = latestRuns(ctx)
            .filter((run) => {
                if (run.state !== 'fixing' || this.lanes.has(run.task) || skip.has(run.task)) return false;
                if (!retryReady(run, nowMs) || this.issueLockedElsewhere(ctx, run.task)) return false;
                const worktree = run.worktree || worktreeFor(ctx.project, run.task);
                const branch = run.branch || branchFor(run.task);
                return worktreeExists(ctx.project.repo, worktree) || branchExists(ctx.project.repo, branch);
            })
            .sort((a, b) => Number(b.data.priority ?? 0) - Number(a.data.priority ?? 0) || compareOldest(a, b));
        for (const run of fixing) {
            if (free <= 0) break;
            const overrides = overridesOf(run);
            this.startLane(ctx, 'builder', run.task, (laneCtx) =>
                runTask(laneCtx, run.task, {
                    resume: true,
                    continueRound: true,
                    stopAfterChecks: true,
                    overrides,
                })
            );
            free--;
            did = true;
        }
        if (free <= 0) return did;

        const issues = new Issues(ctx.db, ctx.bus);
        for (const issue of issues.ready(ctx.project.project)) {
            if (free <= 0) break;
            const key = issue.key;
            if (this.lanes.has(key) || skip.has(key)) continue;
            if (issue.lockedBy && !lockIsStale(issue.lockedBy)) continue;
            const latest = latestRunFor(ctx, key);
            if (latest) {
                const worktree = latest.worktree || worktreeFor(ctx.project, key);
                if (latest.state === 'merged' || latest.state === 'stopped') {
                    this.startLane(ctx, 'builder', key, (laneCtx) =>
                        runTask(laneCtx, key, { stopAfterChecks: true, fresh: true })
                    );
                    free--;
                    did = true;
                } else if (
                    (latest.state === 'needs-human' || latest.state === 'failed') &&
                    worktreeExists(ctx.project.repo, worktree)
                ) {
                    const overrides = overridesOf(latest);
                    this.startLane(ctx, 'builder', key, (laneCtx) =>
                        runTask(laneCtx, key, {
                            resume: true,
                            note: 'A person moved this back to To do',
                            stopAfterChecks: true,
                            overrides,
                        })
                    );
                    free--;
                    did = true;
                }
                continue;
            }
            const worktree = worktreeFor(ctx.project, key);
            const branch = branchFor(key);
            if (worktreeExists(ctx.project.repo, worktree) || branchExists(ctx.project.repo, branch)) {
                continue;
            }
            this.startLane(ctx, 'builder', key, (laneCtx) => runTask(laneCtx, key, { stopAfterChecks: true }));
            free--;
            did = true;
        }
        return did;
    }

    private async maybePush(ctx: PipelineContext, nowMs: number): Promise<boolean> {
        if (!ctx.project.push.enabled) return false;
        if (this.lastPushAt !== undefined && nowMs - this.lastPushAt < TWO_MINUTES) return false;
        this.lastPushAt = nowMs;
        const result = await pushFastForward(ctx.project.repo, {
            remote: ctx.project.push.remote,
            branch: ctx.project.push.branch || ctx.project.base_branch,
            noVerify: ctx.project.push.no_verify,
        });
        if (!result.ok) ctx.log?.(`push failed: ${String(result.error ?? '').slice(0, 200)}`);
        return result.pushed;
    }

    private startLane(
        ctx: PipelineContext,
        kind: LaneKind,
        task: string,
        fn: (laneCtx: PipelineContext) => Promise<Run>
    ): void {
        if (this.lanes.has(task)) return;
        const controller = new AbortController();
        const laneCtx: PipelineContext = { ...ctx, signal: controller.signal };
        const lane: Lane = { kind, task, controller, startedAt: this.nowMs(), stalled: false };
        this.lanes.set(task, lane);
        lane.done = (async () => {
            let completion: Completion;
            try {
                const run = await fn(laneCtx);
                completion = { kind, task, run, stalled: lane.stalled };
            } catch (error) {
                completion = {
                    kind,
                    task,
                    error: error instanceof Error ? error.message : String(error),
                    errorKind: error instanceof PipelineError ? error.kind : undefined,
                    stalled: lane.stalled,
                };
            }
            if (this.lanes.get(task) === lane) this.lanes.delete(task);
            if (!this.stopped) {
                this.completions.push(completion);
                this.wake();
            }
        })();
    }

    /** Stop, and wait until every lane has let go of the database and its processes. */
    async shutdown(): Promise<void> {
        const pending = [...this.lanes.values()].map((l) => l.done);
        this.stop();
        await Promise.all(pending);
    }

    private updateRun(
        ctx: PipelineContext,
        run: Run,
        state: RunState,
        step: string,
        data: Record<string, unknown>,
        opts: { finished?: boolean } = {}
    ): Run {
        const runs = new Runs(ctx.db);
        const before = run.state;
        runs.update(run.id, {
            state,
            step,
            data: { pid: null, ...data },
            finished: opts.finished === true,
        });
        if (opts.finished === false) {
            ctx.db.run('UPDATE runs SET finished_at = NULL WHERE id = ?', [run.id]);
        }
        const updated = runs.get(run.id) as Run;
        if (before !== state) {
            void ctx.bus?.emit({
                type: 'run.state_changed',
                project: updated.project,
                task: updated.task,
                runId: updated.id,
                from: before,
                to: state,
            });
            const issues = new Issues(ctx.db, ctx.bus);
            const issue = issues.get(updated.project, updated.task);
            const target = ISSUE_STATUS_FOR[state];
            if (issue && issue.status !== target && issue.status !== 'cancelled') {
                issues.setStatus(updated.project, updated.task, target);
            }
        }
        if (opts.finished) {
            void ctx.bus?.emit({
                type: 'run.finished',
                project: updated.project,
                task: updated.task,
                runId: updated.id,
                state,
                costUsd: updated.costUsd,
            });
        }
        return updated;
    }

    private say(ctx: PipelineContext, run: Run, body: string): void {
        const issues = new Issues(ctx.db, ctx.bus);
        if (!issues.get(run.project, run.task)) return;
        issues.comment(run.project, run.task, {
            author: 'alakoso',
            authorKind: 'system',
            body,
            runId: run.id,
        });
    }
}
