/**
 * The in-process scheduler (ported from Agent Room's async_loop.py):
 * per project it recovers orphaned runs, detects stalled lanes, rotates models
 * on transient failures, requeues failures, merges one passed run at a time,
 * and fills verifier and builder pools. Each lane is a promise with its own
 * AbortController; git calls are synchronous, so lanes never interleave them.
 */

import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentRole } from '@akoso/adapter-sdk';
import { branchExists, branchFor, git, pushFastForward, worktreeExists } from '@akoso/git';
import { cronMatches, dataDir, logger, newestMtime, nowIso, parseIso, pidAlive } from '@akoso/shared';
import { newActivityRepository } from '../repositories/activity';
import { newAgentRepository } from '../repositories/agent';
import { newApprovalRepository } from '../repositories/approval';
import { lockIsStale } from '../repositories/issue';
import { newPortfolioRepository } from '../repositories/portfolio';
import { newRunRepository } from '../repositories/run';
import { DEFAULT_PORTFOLIO } from '../types/budget';
import { pipelineErrorKind } from '../types/errors';
import type { HeartbeatDue } from '../types/heartbeat';
import type { Issue } from '../types/issue';
import type { PipelineContext, RunState, RunTaskOptions } from '../types/pipeline';
import type { Routine } from '../types/routine';
import type { Run } from '../types/run';
import type { Scheduler, SchedulerLoader, SchedulerOptions } from '../types/scheduler';
import { newAgentService } from './agent';
import { newBudgetServiceFromDb } from './budget';
import { newHeartbeatService } from './heartbeat';
import { newIssueServiceFromDb } from './issue';
import { ACTIVE_STATES, ISSUE_STATUS_FOR, isTransient, mergeTask, runTask, verifyTask, worktreeFor } from './pipeline';
import { recordPushState } from './push-state';
import { claimWaitingAnswer } from './questions';
import { newRoutineServiceFromDb } from './routine';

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

interface HeartbeatLane {
    key: string;
    controller: AbortController;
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
    const runs = newRunRepository({ DB: ctx.db });
    const tasks = ctx.db
        .query("SELECT DISTINCT task FROM runs WHERE project = ? AND kind = 'task' ORDER BY task")
        .all(ctx.project.project) as { task: string }[];
    const out: Run[] = [];
    for (const { task } of tasks) {
        const run = runs.list({ project: ctx.project.project, task, limit: 1 })[0];
        if (run) out.push(run);
    }
    return out;
}

function latestRunFor(ctx: PipelineContext, task: string): Run | undefined {
    return newRunRepository({ DB: ctx.db }).list({ project: ctx.project.project, task, limit: 1 })[0];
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
export function newScheduler(load: SchedulerLoader, opts: SchedulerOptions = {}): Scheduler {
    const intervalMs = opts.intervalMs ?? 2000;
    const once = opts.once ?? false;
    const stallMs = opts.stallMs ?? 20 * 60 * 1000;
    const clock = opts.now ?? (() => Date.now());
    const lanes = new Map<string, Lane>();
    const heartbeatLanes = new Map<string, HeartbeatLane>();
    const completions: Completion[] = [];
    let lastPushAt: number | undefined;
    let stopped = false;
    let sleeping: { timer: ReturnType<typeof setTimeout>; resolve: () => void } | undefined;

    function nowMs(): number {
        const value = clock();
        return value instanceof Date ? value.getTime() : value;
    }

    function wake(): void {
        if (!sleeping) return;
        clearTimeout(sleeping.timer);
        const resolve = sleeping.resolve;
        sleeping = undefined;
        resolve();
    }

    function wait(ms: number): Promise<void> {
        if (stopped) return Promise.resolve();
        return new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
                if (sleeping?.timer === timer) sleeping = undefined;
                resolve();
            }, ms);
            sleeping = { timer, resolve };
        });
    }

    /** Abort every running lane and stop the loop. */
    function stop(): void {
        stopped = true;
        for (const lane of lanes.values()) lane.controller.abort();
        for (const lane of heartbeatLanes.values()) lane.controller.abort();
        wake();
    }

    /** Run ticks until stop(), or until there is nothing left to do when `once` is set. */
    async function run(): Promise<void> {
        while (!stopped) {
            const did = await tick();
            if (stopped) break;
            if (once) {
                if (!did && lanes.size === 0 && heartbeatLanes.size === 0 && completions.length === 0) break;
                if (!did) await wait(intervalMs);
            } else if (!did) {
                await wait(intervalMs);
            }
        }
    }

    /** Do one pass over recovery, stalls, finished lanes, requeue, merge, verifiers, builders and push. */
    async function tick(): Promise<boolean> {
        if (stopped) return false;
        const ctx = load();
        const now = nowMs();
        let did = false;
        const recovered = recover(ctx);
        if (recovered.size) did = true;
        const skip = new Set(recovered);

        if (checkStalls(ctx, now)) did = true;

        if (completions.length) {
            const done = completions.splice(0);
            did = true;
            for (const item of done) {
                skip.add(item.task);
                if (stopped) break;
                if (applyCompletion(ctx, item)) did = true;
            }
        }

        const budgets = newBudgetServiceFromDb({ DB: ctx.db, bus: ctx.bus });
        const nowDate = new Date(now);
        const evaluation = budgets.evaluate(nowDate);
        if (evaluation.warnings.length || evaluation.exceeded.length) did = true;
        const projectPortfolio =
            newPortfolioRepository({ DB: ctx.db }).projectPortfolio(ctx.project.project) ?? DEFAULT_PORTFOLIO;
        const projectBlocked =
            budgets.isOverBudget('project', ctx.project.project, nowDate) ||
            budgets.isOverBudget('portfolio', projectPortfolio, nowDate);
        const paused = pausedAgentNames(ctx);

        if (claimAnswers(ctx, skip, projectBlocked, budgets, nowDate, paused)) did = true;
        if (autoRequeue(ctx, now, projectBlocked, budgets, nowDate, paused)) did = true;
        if (await mergeOne(ctx, skip, projectBlocked)) did = true;
        if (fillVerifiers(ctx, now, skip, projectBlocked)) did = true;
        if (fireRoutines(ctx, now, projectBlocked, budgets, nowDate, paused)) did = true;
        if (fillBuilders(ctx, now, skip, projectBlocked, budgets, nowDate, paused)) did = true;
        if (fireHeartbeats(ctx, now, projectBlocked, budgets, nowDate)) did = true;
        if (await maybePush(ctx, now)) did = true;
        return did;
    }

    /** Named agents in this project whose paused flag is on. */
    function pausedAgentNames(ctx: PipelineContext): Set<string> {
        const service = newAgentService({ agents: newAgentRepository({ DB: ctx.db }) });
        return new Set(
            service
                .list({ name: ctx.project.project, path: ctx.project.repo })
                .filter((agent) => agent.paused)
                .map((agent) => agent.name)
        );
    }

    function recover(ctx: PipelineContext): Set<string> {
        const recovered = new Set<string>();
        for (const run of latestRuns(ctx)) {
            const state = run.state as RunState;
            if (!ACTIVE_STATES.includes(state) || state === 'fixing' || state === 'queued') continue;
            if (lanes.has(run.task)) continue;
            const pid = Number(run.data.pid);
            if (pid !== process.pid && pidAlive(pid)) continue;
            if (state === 'merging') {
                const lock = join(runsRootOf(ctx), 'merge.lock');
                if (existsSync(lock)) {
                    git(ctx.project.repo, 'reset', '--hard', 'HEAD');
                    rmSync(lock, { force: true });
                }
                updateRun(
                    ctx,
                    run,
                    'passed',
                    'ready to merge (recovered after restart)',
                    { error: null },
                    { finished: false }
                );
            } else if (state === 'verifying') {
                updateRun(ctx, run, 'built', 'awaiting verifier (recovered after restart)', {}, { finished: false });
            } else {
                const worktree = run.worktree || worktreeFor(ctx.project, run.task);
                if (worktreeExists(ctx.project.repo, worktree)) {
                    updateRun(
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
                    const updated = updateRun(
                        ctx,
                        run,
                        'failed',
                        'interrupted; no worktree',
                        { error: 'interrupted by a restart with no worktree' },
                        { finished: true }
                    );
                    say(ctx, updated, 'Interrupted by a restart with no worktree.');
                }
            }
            recovered.add(run.task);
        }
        return recovered;
    }

    function checkStalls(ctx: PipelineContext, nowMs: number): boolean {
        let did = false;
        for (const lane of [...lanes.values()]) {
            if (lane.stalled) continue;
            const run = latestRunFor(ctx, lane.task);
            const lastActivity = Math.max(lane.startedAt, newestMtime(runActivityPaths(run)));
            if (nowMs - lastActivity > stallMs) {
                lane.stalled = true;
                if (run) {
                    newRunRepository({ DB: ctx.db }).update(run.id, {
                        data: { stalled: true, stalled_at: nowIso(new Date(nowMs)) },
                    });
                }
                lane.controller.abort();
                did = true;
            }
        }
        return did;
    }

    function applyCompletion(ctx: PipelineContext, done: Completion): boolean {
        const latest = latestRunFor(ctx, done.task) ?? done.run;
        if (!latest) return false;
        if (done.kind === 'builder') {
            if (done.stalled) {
                failBuild(ctx, latest, 'no activity for 20 minutes');
                return true;
            }
            if (latest.state === 'failed') {
                const reason = String(latest.data.error ?? done.error ?? 'builder exited without finishing');
                failBuild(ctx, latest, reason);
                return true;
            }
        } else if (done.kind === 'verifier') {
            if (done.stalled) {
                failVerify(ctx, latest, 'no activity for 20 minutes');
                return true;
            }
            if (latest.state === 'failed') {
                const reason = String(latest.data.error ?? done.error ?? 'verifier exited without finishing');
                failVerify(ctx, latest, reason);
                return true;
            }
        } else if (done.kind === 'merge') {
            if (done.error && latest.state === 'passed' && !/another merge/i.test(done.error)) {
                const updated = updateRun(
                    ctx,
                    latest,
                    'needs-human',
                    'merge failed',
                    { error: done.error.slice(0, 3000) },
                    { finished: true }
                );
                say(ctx, updated, `The merge failed and needs a person.\n\n${done.error.slice(-1500)}`);
                return true;
            }
            if (done.stalled) return true;
        }
        return false;
    }

    function failBuild(ctx: PipelineContext, run: Run, reason: string): void {
        if (isTransient({ data: { ...run.data, error: reason } })) {
            const candidate = nextFallback(ctx, run);
            if (candidate) {
                updateRun(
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
                updateRun(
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
                        retry_after: nowIso(new Date(nowMs() + FIFTEEN_MINUTES)),
                    },
                    { finished: false }
                );
            }
            return;
        }
        const attempts = Number(run.data.build_failures ?? 0) + 1;
        if (attempts <= 1) {
            updateRun(
                ctx,
                run,
                'fixing',
                'builder crashed',
                { issues: reason, error: reason, verdict: 'FAIL', build_failures: attempts },
                { finished: false }
            );
            return;
        }
        const updated = updateRun(
            ctx,
            run,
            'needs-human',
            'builder failed',
            { issues: reason, error: reason, build_failures: attempts },
            { finished: true }
        );
        say(ctx, updated, `The build failed and needs a person.\n\n${reason.slice(0, 2000)}`);
    }

    function failVerify(ctx: PipelineContext, run: Run, reason: string): void {
        if (isTransient({ data: { ...run.data, error: reason } })) {
            const candidate = nextFallback(ctx, run);
            if (candidate) {
                updateRun(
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
                updateRun(
                    ctx,
                    run,
                    'built',
                    'waiting for model quota',
                    {
                        error: reason,
                        rotation: null,
                        overrides: null,
                        retry_after: nowIso(new Date(nowMs() + FIFTEEN_MINUTES)),
                    },
                    { finished: false }
                );
            }
            return;
        }
        const attempts = Number(run.data.verify_failures ?? 0) + 1;
        if (attempts <= 1) {
            updateRun(
                ctx,
                run,
                'built',
                'awaiting verifier (retry)',
                { error: reason, verify_failures: attempts },
                { finished: false }
            );
            return;
        }
        const updated = updateRun(
            ctx,
            run,
            'needs-human',
            'verifier failed',
            { error: reason, verify_failures: attempts },
            { finished: true }
        );
        say(ctx, updated, `The verifier failed and needs a person.\n\n${reason.slice(0, 2000)}`);
    }

    function nextFallback(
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

    function autoRequeue(
        ctx: PipelineContext,
        nowMs: number,
        projectBlocked: boolean,
        budgets: ReturnType<typeof newBudgetServiceFromDb>,
        nowDate: Date,
        paused: Set<string>
    ): boolean {
        if (projectBlocked) return false;
        let did = false;
        const limit = Number(ctx.project.limits.requeue_attempts ?? 0);
        const issues = newIssueServiceFromDb({ DB: ctx.db, bus: ctx.bus });
        const candidates = latestRuns(ctx)
            .filter((run) => run.state === 'needs-human' || run.state === 'failed')
            .sort(compareOldest);
        for (const run of candidates) {
            if (lanes.has(run.task) || run.data.gave_up) continue;
            const issue = issues.get(ctx.project.project, run.task);
            const assignee = issue?.assignee?.trim();
            if (assignee && (budgets.isOverBudget('agent', assignee, nowDate) || paused.has(assignee))) continue;
            const retryAt = parseIso(typeof run.data.retry_after === 'string' ? run.data.retry_after : null);
            if (retryAt !== null && retryAt * 1000 > nowMs) continue;
            const attempts = Number(run.data.requeue_count ?? 0);
            const worktree = run.worktree || worktreeFor(ctx.project, run.task);
            const previous = String(run.data.issues ?? run.data.error ?? '').trim();
            if (attempts < limit && worktreeExists(ctx.project.repo, worktree)) {
                const note = `Automatic retry ${attempts + 1}/${limit} after \`${run.state}\`. Read the findings, keep useful work, finish the task and commit.`;
                const issuesText = previous ? `${note}\n\n${previous}` : note;
                updateRun(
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
                const at = nowIso(new Date(nowMs));
                const reason =
                    attempts >= limit
                        ? `automatic retries exhausted after ${attempts} attempt(s)${previous ? `: ${previous}` : ''}`
                        : `no worktree left to resume${previous ? `: ${previous}` : ''}`;
                const runs = newRunRepository({ DB: ctx.db });
                runs.update(run.id, {
                    data: { gave_up: true, gave_up_at: at, gave_up_reason: reason.slice(0, 1000) },
                });
                if (issue && issue.status !== 'done' && issue.status !== 'cancelled') {
                    issues.update(
                        ctx.project.project,
                        run.task,
                        {
                            ...(issue.status !== 'blocked' ? { status: 'blocked' as const } : {}),
                            blockedReason: reason.slice(0, 1000),
                            blockedAt: at,
                        },
                        undefined
                    );
                }
                did = true;
            }
        }
        return did;
    }

    function issueLockedElsewhere(ctx: PipelineContext, key: string): boolean {
        const issue: Issue | null = newIssueServiceFromDb({ DB: ctx.db, bus: ctx.bus }).get(ctx.project.project, key);
        return Boolean(issue?.lockedBy && !lockIsStale(issue.lockedBy));
    }

    function issueOpen(ctx: PipelineContext, key: string): boolean {
        const issue = newIssueServiceFromDb({ DB: ctx.db, bus: ctx.bus }).get(ctx.project.project, key);
        return Boolean(issue && issue.status !== 'done' && issue.status !== 'cancelled');
    }

    async function mergeOne(ctx: PipelineContext, skip: Set<string>, projectBlocked: boolean): Promise<boolean> {
        if (projectBlocked) return false;
        if (!ctx.project.limits.auto_merge) return false;
        if ([...lanes.values()].some((lane) => lane.kind === 'merge')) return false;
        const approvals = newApprovalRepository({ DB: ctx.db });
        const pendingMerge = (key: string) =>
            approvals.list({
                project: ctx.project.project,
                kind: 'merge',
                status: 'pending',
                subject: `issue:${key}`,
                limit: 100,
            }).length > 0;
        const candidates = latestRuns(ctx)
            .filter(
                (run) =>
                    run.state === 'passed' &&
                    !lanes.has(run.task) &&
                    !skip.has(run.task) &&
                    issueOpen(ctx, run.task) &&
                    !issueLockedElsewhere(ctx, run.task) &&
                    !pendingMerge(run.task)
            )
            .sort(compareOldest);
        const run = candidates[0];
        if (!run) return false;
        startLane(ctx, 'merge', run.task, (laneCtx) => mergeTask(laneCtx, run.task, { autoFix: true }));
        return true;
    }

    function fillVerifiers(ctx: PipelineContext, nowMs: number, skip: Set<string>, projectBlocked: boolean): boolean {
        if (projectBlocked) return false;
        const capacity = Math.max(0, Number(ctx.project.limits.verifiers ?? 0));
        let free = capacity - [...lanes.values()].filter((lane) => lane.kind === 'verifier').length;
        if (free <= 0) return false;
        const candidates = latestRuns(ctx)
            .filter((run) => {
                if (run.state !== 'built' || lanes.has(run.task) || skip.has(run.task)) return false;
                if (!retryReady(run, nowMs) || issueLockedElsewhere(ctx, run.task)) return false;
                const worktree = run.worktree || worktreeFor(ctx.project, run.task);
                const branch = run.branch || branchFor(run.task);
                return worktreeExists(ctx.project.repo, worktree) && branchExists(ctx.project.repo, branch);
            })
            .sort(compareOldest);
        let did = false;
        for (const run of candidates) {
            if (free <= 0) break;
            const overrides = overridesOf(run);
            startLane(ctx, 'verifier', run.task, (laneCtx) => verifyTask(laneCtx, run.task, { overrides }));
            free--;
            did = true;
        }
        return did;
    }

    /** A human replied after a run asked a question: claim it and queue the same run to resume. */
    function claimAnswers(
        ctx: PipelineContext,
        skip: Set<string>,
        projectBlocked: boolean,
        budgets: ReturnType<typeof newBudgetServiceFromDb>,
        nowDate: Date,
        paused: Set<string>
    ): boolean {
        if (projectBlocked) return false;
        const issues = newIssueServiceFromDb({ DB: ctx.db, bus: ctx.bus });
        const all = latestRuns(ctx);
        const capacity = Math.max(0, Number(ctx.project.limits.builders ?? 0));
        const activeBuilders = [...lanes.values()].filter((lane) => lane.kind === 'builder').length;
        const queuedFixing = all.filter((run) => run.state === 'fixing' && !lanes.has(run.task)).length;
        let free = capacity - activeBuilders - queuedFixing;
        if (free <= 0) return false;
        let did = false;
        const waiting = all
            .filter((run) => run.state === 'waiting' && !lanes.has(run.task) && !skip.has(run.task))
            .sort(compareOldest);
        for (const run of waiting) {
            if (free <= 0) break;
            const issue = issues.get(ctx.project.project, run.task);
            if (!issue || issue.status === 'done' || issue.status === 'cancelled') continue;
            const assignee = issue.assignee?.trim();
            if (assignee && (budgets.isOverBudget('agent', assignee, nowDate) || paused.has(assignee))) continue;
            const worktree = run.worktree || worktreeFor(ctx.project, run.task);
            const branch = run.branch || branchFor(run.task);
            if (!worktreeExists(ctx.project.repo, worktree) || !branchExists(ctx.project.repo, branch)) continue;
            if (issue.lockedBy && !lockIsStale(issue.lockedBy)) continue;
            const claimed = claimWaitingAnswer({ db: ctx.db, run, issueService: issues, bus: ctx.bus });
            if (claimed) {
                did = true;
                free--;
            }
        }
        return did;
    }

    function fillBuilders(
        ctx: PipelineContext,
        nowMs: number,
        skip: Set<string>,
        projectBlocked: boolean,
        budgets: ReturnType<typeof newBudgetServiceFromDb>,
        nowDate: Date,
        paused: Set<string>
    ): boolean {
        if (projectBlocked) return false;
        const capacity = Math.max(0, Number(ctx.project.limits.builders ?? 0));
        let free = capacity - [...lanes.values()].filter((lane) => lane.kind === 'builder').length;
        if (free <= 0) return false;
        let did = false;
        const issues = newIssueServiceFromDb({ DB: ctx.db, bus: ctx.bus });
        const fixing = latestRuns(ctx)
            .filter((run) => {
                if (run.state !== 'fixing' || lanes.has(run.task) || skip.has(run.task)) return false;
                if (!retryReady(run, nowMs) || issueLockedElsewhere(ctx, run.task)) return false;
                const assignee = issues.get(ctx.project.project, run.task)?.assignee?.trim();
                if (assignee && (budgets.isOverBudget('agent', assignee, nowDate) || paused.has(assignee)))
                    return false;
                const worktree = run.worktree || worktreeFor(ctx.project, run.task);
                const branch = run.branch || branchFor(run.task);
                return worktreeExists(ctx.project.repo, worktree) || branchExists(ctx.project.repo, branch);
            })
            .sort((a, b) => Number(b.data.priority ?? 0) - Number(a.data.priority ?? 0) || compareOldest(a, b));
        for (const run of fixing) {
            if (free <= 0) break;
            const overrides = overridesOf(run);
            const answer =
                typeof run.data.answer === 'string' && run.data.answer.trim() ? run.data.answer.trim() : undefined;
            startLane(ctx, 'builder', run.task, (laneCtx) =>
                runTask(laneCtx, run.task, {
                    resume: true,
                    ...(answer ? { answer } : { continueRound: true }),
                    stopAfterChecks: true,
                    overrides,
                })
            );
            free--;
            did = true;
        }
        if (free <= 0) return did;

        for (const issue of issues.ready(ctx.project.project)) {
            if (free <= 0) break;
            const key = issue.key;
            if (lanes.has(key) || skip.has(key)) continue;
            const assignee = issue.assignee?.trim();
            if (assignee && (budgets.isOverBudget('agent', assignee, nowDate) || paused.has(assignee))) continue;
            if (issue.lockedBy && !lockIsStale(issue.lockedBy)) continue;
            const latest = latestRunFor(ctx, key);
            if (latest) {
                const worktree = latest.worktree || worktreeFor(ctx.project, key);
                if (latest.state === 'merged' || latest.state === 'stopped') {
                    startLane(ctx, 'builder', key, (laneCtx) =>
                        runTask(laneCtx, key, { stopAfterChecks: true, fresh: true })
                    );
                    free--;
                    did = true;
                } else if (
                    (latest.state === 'needs-human' || latest.state === 'failed') &&
                    worktreeExists(ctx.project.repo, worktree)
                ) {
                    const overrides = overridesOf(latest);
                    startLane(ctx, 'builder', key, (laneCtx) =>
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
            startLane(ctx, 'builder', key, (laneCtx) => runTask(laneCtx, key, { stopAfterChecks: true }));
            free--;
            did = true;
        }
        return did;
    }

    /** Fire due cron routines once per matching minute; errors are logged and never stop the tick. */
    function fireRoutines(
        ctx: PipelineContext,
        nowMs: number,
        projectBlocked: boolean,
        budgets: ReturnType<typeof newBudgetServiceFromDb>,
        nowDate: Date,
        paused: Set<string>
    ): boolean {
        if (projectBlocked) return false;
        const service = newRoutineServiceFromDb({ DB: ctx.db, bus: ctx.bus });
        let routines: Routine[];
        try {
            routines = service.list({ project: ctx.project.project });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            logger.warn({ project: ctx.project.project, err: error }, '[Scheduler][Routine] list failed');
            ctx.log?.(`routine check failed: ${message}`);
            return false;
        }
        let did = false;
        for (const routine of routines) {
            if (!routine.enabled) continue;
            const assignee = routine.assignee?.trim();
            if (assignee && (budgets.isOverBudget('agent', assignee, nowDate) || paused.has(assignee))) continue;
            try {
                if (!cronMatches(routine.cron, nowMs)) continue;
                const result = service.trigger(routine.id, { source: 'cron', now: nowMs, actor: 'scheduler' });
                if (!result) continue;
                did = true;
                ctx.log?.(`routine ${routine.name} created ${result.issue.key}`);
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                logger.warn(
                    { project: ctx.project.project, routineId: routine.id, routine: routine.name, err: error },
                    '[Scheduler][Routine] failed'
                );
                ctx.log?.(`routine ${routine.name} failed: ${message}`);
                try {
                    newActivityRepository({ DB: ctx.db }).create({
                        project: ctx.project.project,
                        kind: 'routine.failed',
                        message: `routine ${routine.name} failed: ${message}`,
                        data: { routineId: routine.id, routine: routine.name, error: message },
                    });
                } catch {
                    /* best effort: a logging write must not stop the scheduler */
                }
            }
        }
        return did;
    }

    /** Start due heartbeats (T23) in background lanes, capped so task builders keep their slots. */
    function fireHeartbeats(
        ctx: PipelineContext,
        nowMs: number,
        projectBlocked: boolean,
        budgets: ReturnType<typeof newBudgetServiceFromDb>,
        nowDate: Date
    ): boolean {
        const limit = Math.max(0, opts.heartbeatsPerTick ?? 1);
        if (limit === 0) return false;
        const service = newHeartbeatService({
            db: ctx.db,
            registry: ctx.registry,
            bus: ctx.bus,
            runsRoot: runsRootOf(ctx),
            overBudget: (agent, project) =>
                Boolean(opts.overBudget?.(agent, project)) ||
                projectBlocked ||
                budgets.isOverBudget('agent', agent.name, nowDate),
        });
        let due: HeartbeatDue[];
        try {
            due = service.due(ctx.project, nowMs);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            ctx.log?.(`heartbeat check failed: ${message}`);
            return false;
        }
        let started = 0;
        for (const candidate of due) {
            if (started >= limit) break;
            const key = `${ctx.project.project}\u0000${candidate.agent.name}`;
            if (heartbeatLanes.has(key)) continue;
            const claim = service.claim(candidate, nowMs);
            if (!claim) continue;
            started++;
            const controller = new AbortController();
            const lane: HeartbeatLane = { key, controller };
            heartbeatLanes.set(key, lane);
            ctx.log?.(`heartbeat ${claim.agent.name} started (${claim.reasons.join(', ')}) -> run ${claim.run.id}`);
            lane.done = (async () => {
                try {
                    const finished = await service.execute(claim, { signal: controller.signal });
                    ctx.log?.(`heartbeat ${claim.agent.name} finished: ${finished.state} (run ${finished.id})`);
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    ctx.log?.(`heartbeat ${claim.agent.name} failed: ${message}`);
                } finally {
                    if (heartbeatLanes.get(key) === lane) heartbeatLanes.delete(key);
                    wake();
                }
            })();
        }
        return started > 0;
    }

    async function maybePush(ctx: PipelineContext, nowMs: number): Promise<boolean> {
        if (!ctx.project.push.enabled) return false;
        if (lastPushAt !== undefined && nowMs - lastPushAt < TWO_MINUTES) return false;
        lastPushAt = nowMs;
        const result = await pushFastForward(ctx.project.repo, {
            remote: ctx.project.push.remote,
            branch: ctx.project.push.branch || ctx.project.base_branch,
            noVerify: ctx.project.push.no_verify,
        });
        recordPushState(runsRootOf(ctx), result);
        if (!result.ok) ctx.log?.(`push failed: ${String(result.error ?? '').slice(0, 200)}`);
        return result.pushed;
    }

    function startLane(
        ctx: PipelineContext,
        kind: LaneKind,
        task: string,
        fn: (laneCtx: PipelineContext) => Promise<Run>
    ): void {
        if (lanes.has(task)) return;
        const controller = new AbortController();
        const laneCtx: PipelineContext = { ...ctx, signal: controller.signal };
        const lane: Lane = { kind, task, controller, startedAt: nowMs(), stalled: false };
        lanes.set(task, lane);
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
                    errorKind: pipelineErrorKind(error),
                    stalled: lane.stalled,
                };
            }
            if (lanes.get(task) === lane) lanes.delete(task);
            if (!stopped) {
                completions.push(completion);
                wake();
            }
        })();
    }

    /** Stop, and wait until every lane has let go of the database and its processes. */
    async function shutdown(): Promise<void> {
        const pending = [...lanes.values()].map((l) => l.done);
        const heartbeats = [...heartbeatLanes.values()].map((l) => l.done);
        stop();
        await Promise.all([...pending, ...heartbeats]);
    }

    function updateRun(
        ctx: PipelineContext,
        run: Run,
        state: RunState,
        step: string,
        data: Record<string, unknown>,
        opts: { finished?: boolean } = {}
    ): Run {
        const runs = newRunRepository({ DB: ctx.db });
        const before = run.state;
        runs.update(run.id, {
            state,
            step,
            data: { pid: null, stalled: null, stalled_at: null, ...data },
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
            const issues = newIssueServiceFromDb({ DB: ctx.db, bus: ctx.bus });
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

    function say(ctx: PipelineContext, run: Run, body: string): void {
        const issues = newIssueServiceFromDb({ DB: ctx.db, bus: ctx.bus });
        if (!issues.get(run.project, run.task)) return;
        issues.comment(run.project, run.task, {
            author: 'akoso',
            authorKind: 'system',
            body,
            runId: run.id,
        });
    }

    return { tick, run, stop, shutdown };
}
