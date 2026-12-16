/**
 * HTTP API for the "needs you" diagnosis: list and detail problems, and run
 * the actions a problem offers (agent fix, retry, merge, clean, unblock, …).
 */

import { getProject, listProjects, loadProject, type ResolvedProject } from '@akoso/config';
import {
    agentFixNote,
    claimWaitingAnswer,
    cleanTask,
    diagnoseAll,
    diagnoseProject,
    getProblem,
    isInstanceAdmin,
    mergeTask,
    newRunRepository,
    type PipelineContext,
    type Problem,
    type ProblemAction,
    problemDetail,
    recordPushState,
    runTask,
    verifyTask,
    worktreeFor,
} from '@akoso/core';
import { branchExists, git, gitOk, pushFastForward, removeWorktree, worktreeExists } from '@akoso/git';
import { killTree, logger, pidAlive } from '@akoso/shared';
import type { Context } from 'hono';
import { bad, errorResponse, serverErrorResponse, successResponse } from '../lib/response';
import { problemActionSchema } from '../lib/validations';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { actorId, currentUser, displayName, projectRunsRoot } from './context';

function parseProblemId(raw: string): { project: string; task: string; id: string } {
    let id = raw;
    try {
        id = decodeURIComponent(raw);
    } catch {
        /* keep raw */
    }
    const sep = id.indexOf(':');
    if (sep <= 0 || sep === id.length - 1) throw bad(`no problem ${id}`, HttpStatusCode.NotFound);
    return { project: id.slice(0, sep), task: id.slice(sep + 1), id };
}

function projectFor(server: Server, context: Context, name: string, action: 'view' | 'edit_issue' | 'run') {
    server.access.assertCan(currentUser(context), name, action);
    const row = getProject(server.db, name);
    if (!row) throw bad(`unknown project: ${name}`, HttpStatusCode.NotFound);
    return loadProject(row.path);
}

function pipelineContext(
    server: Server,
    project: ResolvedProject,
    actor: string | null,
    signal?: AbortSignal
): PipelineContext {
    return {
        db: server.db,
        registry: server.registry,
        project,
        bus: server.bus,
        runsRoot: projectRunsRoot(server, project.project),
        actor: actor ?? undefined,
        signal,
        telemetry: server.telemetry,
    };
}

function latestRun(server: Server, project: string, task: string) {
    return newRunRepository({ DB: server.db }).list({ project, task, limit: 1 })[0];
}

function noteFor(problem: Problem, run: ReturnType<typeof latestRun>, project: ResolvedProject): string {
    const note = agentFixNote(problem, run, project);
    if (note) return note;
    return [problem.headline, problem.summary, problem.next, problem.excerpt]
        .filter((part) => part?.trim())
        .join('\n\n');
}

/** Clear the supervisor's block on an issue and the latest run's give-up marker. */
export function unblockIssue(server: Server, project: string, key: string, actor: string | null) {
    const issues = server.services.issue;
    const issue = issues.require(project, key);
    const updated = issues.update(
        project,
        key,
        {
            status: issue.status === 'blocked' ? 'todo' : issue.status,
            blockedReason: null,
            blockedAt: null,
        },
        actor ?? undefined
    );
    const run = latestRun(server, project, key);
    if (run) {
        newRunRepository({ DB: server.db }).update(run.id, {
            data: {
                gave_up: null,
                gave_up_reason: null,
                gave_up_at: null,
                retry_after: null,
                requeue_count: 0,
            },
        });
    }
    return updated;
}

export function problemsHttpService(server: Server) {
    const controllers = new Map<string, AbortController>();

    function registerProblemRoutes(router: Router) {
        router.get('/problems', list);
        router.get('/problems/:id', get);
        router.post('/problems/:id/action', action);
    }

    function diagnoseInput(project: ResolvedProject) {
        return {
            db: server.db,
            project,
            runsRoot: projectRunsRoot(server, project.project),
        };
    }

    function list(context: Context) {
        try {
            const user = currentUser(context);
            const q = context.req.query().project;
            let data: Problem[];
            if (q) {
                const project = projectFor(server, context, q, 'view');
                data = diagnoseProject(diagnoseInput(project));
            } else {
                const visible = new Set(server.access.visibleProjects(user));
                const projects = listProjects(server.db)
                    .filter((row) => visible.has(row.name))
                    .map((row) => loadProject(row.path));
                data = diagnoseAll({
                    db: server.db,
                    projects,
                    runsRoot: (project) => projectRunsRoot(server, project.project),
                });
            }
            if (!isInstanceAdmin(user)) {
                data = data.filter((problem) => problem.kind !== 'budget' || problem.budget?.scope === 'project');
            }
            return successResponse(context, HttpStatusCode.Ok, 'Problems listed', data);
        } catch (error) {
            return serverErrorResponse(context, '[ProblemsHttpService][List]', error);
        }
    }

    function get(context: Context) {
        try {
            const { project: name, id } = parseProblemId(context.req.param('id') ?? '');
            const project = projectFor(server, context, name, 'view');
            const user = currentUser(context);
            const input = diagnoseInput(project);
            const found = getProblem(input, id);
            if (!found) throw bad(`no problem ${id}`, HttpStatusCode.NotFound);
            if (found.kind === 'budget' && found.budget?.scope !== 'project' && !isInstanceAdmin(user)) {
                throw bad(`no problem ${id}`, HttpStatusCode.NotFound);
            }
            const data = problemDetail(input, id);
            return successResponse(context, HttpStatusCode.Ok, 'Problem found', data);
        } catch (error) {
            return serverErrorResponse(context, '[ProblemsHttpService][Get]', error);
        }
    }

    async function body<T>(context: Context): Promise<T> {
        try {
            return (await context.req.json()) as T;
        } catch {
            throw bad('the request body must be JSON');
        }
    }

    function activity(
        context: Context,
        name: string,
        task: string,
        kind: string,
        message: string,
        data?: Record<string, unknown>
    ): void {
        const actor = actorId(server, context);
        if (!actor) return;
        server.repo.activity.create({
            project: name,
            task: task || null,
            actor,
            kind,
            message,
            data,
        });
    }

    function startBackground(
        context: Context,
        name: string,
        task: string,
        action: ProblemAction,
        project: ResolvedProject,
        run: (ctx: PipelineContext) => Promise<unknown>
    ) {
        const actor = actorId(server, context);
        const key = `${name}:${task}`;
        const controller = new AbortController();
        controllers.set(key, controller);
        const ctx = pipelineContext(server, project, actor, controller.signal);
        void (async () => {
            try {
                await run(ctx);
            } catch (error) {
                logger.error({ project: name, task, action, err: error });
            } finally {
                if (controllers.get(key) === controller) controllers.delete(key);
                server.feed.check(true);
            }
        })();
        server.feed.check(true);
        return successResponse(context, HttpStatusCode.Accepted, 'Action started', { ok: true, action });
    }

    async function action(context: Context) {
        try {
            const { project: name, task, id } = parseProblemId(context.req.param('id') ?? '');
            const project = projectFor(server, context, name, 'view');
            const parsed = problemActionSchema.safeParse(await body<unknown>(context));
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid action'
                );
            }
            const choice = parsed.data.action;
            if (choice === 'open') throw bad('open is a dashboard action, not an API action');
            if (choice === 'resolve') throw bad('resolve conflicts in the task conflict resolver');
            const input = diagnoseInput(project);
            const problem = getProblem(input, id);
            if (!problem) throw bad(`no problem ${id}`, HttpStatusCode.NotFound);
            if (!problem.actions.includes(choice)) {
                throw bad(`action ${choice} is not available for this problem`);
            }
            if (choice === 'raise-cap' || choice === 'override-once') {
                const user = currentUser(context);
                const info = problem.budget;
                if (!info) throw bad(`problem ${id} has no budget details`);
                if (info.scope === 'project') {
                    server.access.assertCan(user, name, 'settings');
                } else if (!isInstanceAdmin(user)) {
                    throw bad('only an instance admin can manage agent or portfolio budgets', HttpStatusCode.Forbidden);
                }
                const actor = actorId(server, context);
                if (choice === 'raise-cap') {
                    const cap = parsed.data.monthlyCapUsd ?? parsed.data.amount;
                    if (cap === undefined) throw bad('a new monthly cap (amount) is required');
                    const updated = server.services.budget.update(info.budgetId, { monthlyCapUsd: cap }, actor);
                    server.repo.activity.create({
                        project: name,
                        task: null,
                        actor,
                        kind: 'budget.cap_raised',
                        message: `raised the ${info.scope} budget for ${info.target} to $${updated.monthlyCapUsd.toFixed(2)}/month`,
                        data: {
                            budgetId: updated.id,
                            scope: updated.scope,
                            target: updated.target,
                            monthlyCapUsd: updated.monthlyCapUsd,
                        },
                    });
                    server.feed.check(true);
                    const status = server.services.budget.status().find((item) => item.id === updated.id) ?? null;
                    return successResponse(context, HttpStatusCode.Ok, 'Budget cap raised', {
                        ok: true,
                        action: choice,
                        budget: updated,
                        status,
                    });
                }
                const approval = server.services.budget.requestOverride(info.budgetId, actor);
                server.repo.activity.create({
                    project: name,
                    task: null,
                    actor,
                    kind: 'budget.override_requested',
                    message: `requested an override for the ${info.scope} budget ${info.target} (${info.period})`,
                    data: {
                        budgetId: info.budgetId,
                        scope: info.scope,
                        target: info.target,
                        period: info.period,
                        approvalId: approval.id,
                    },
                });
                server.feed.check(true);
                return successResponse(context, HttpStatusCode.Ok, 'Override requested', {
                    ok: true,
                    action: choice,
                    approval,
                });
            }
            server.access.assertCan(currentUser(context), name, choice === 'unblock' ? 'edit_issue' : 'run');
            const label = choice;

            if (!task && !['stash', 'commit-base', 'push'].includes(choice)) {
                throw bad(`action ${choice} needs a task`);
            }

            if (choice === 'unblock') {
                const updated = unblockIssue(server, name, task, actorId(server, context));
                activity(context, name, task, 'issue.updated', `unblocked ${task}`);
                server.feed.check(true);
                return successResponse(context, HttpStatusCode.Ok, 'Unblocked', {
                    ok: true,
                    action: choice,
                    issue: updated,
                });
            }

            if (choice === 'stash') {
                gitOk(project.repo, 'stash', 'push', '--include-untracked', '-m', 'Akoso: stash main checkout changes');
                activity(context, name, task, 'git.stash', 'stashed changes in the main checkout', { action: choice });
                server.feed.check(true);
                return successResponse(context, HttpStatusCode.Ok, 'Changes stashed', { ok: true, action: choice });
            }

            if (choice === 'commit-base') {
                const status = git(project.repo, 'status', '--porcelain').stdout.trim();
                if (!status) throw bad('there are no changes to commit in the main checkout');
                gitOk(project.repo, 'add', '-A');
                const message = parsed.data.message?.trim() || 'chore: save uncommitted changes from the main checkout';
                const result = git(project.repo, 'commit', '-m', message);
                if (result.code !== 0) {
                    throw bad(`could not commit the main checkout: ${`${result.stdout}\n${result.stderr}`.trim()}`);
                }
                activity(context, name, task, 'git.commit', 'committed changes in the main checkout', {
                    action: choice,
                    message,
                });
                server.feed.check(true);
                return successResponse(context, HttpStatusCode.Ok, 'Changes committed', { ok: true, action: choice });
            }

            if (choice === 'push') {
                if (!project.push.enabled) throw bad('push is not enabled for this project');
                activity(context, name, task, 'run.requested', 'push requested', { action: choice });
                void (async () => {
                    const result = await pushFastForward(project.repo, {
                        remote: project.push.remote,
                        branch: project.push.branch || project.base_branch,
                        noVerify: project.push.no_verify,
                    });
                    recordPushState(projectRunsRoot(server, name), result);
                    if (!result.ok) {
                        logger.warn({
                            project: name,
                            remote: result.remote,
                            err: result.error,
                            msg: 'push failed',
                        });
                    }
                    server.feed.check(true);
                })();
                return successResponse(context, HttpStatusCode.Accepted, 'Push started', { ok: true, action: choice });
            }

            activity(context, name, task, 'run.requested', `${label} requested`, { action: choice });
            const actor = actorId(server, context);

            if (choice === 'clean') {
                cleanTask(pipelineContext(server, project, actor), task);
                server.feed.check(true);
                return successResponse(context, HttpStatusCode.Ok, 'Cleaned up', { ok: true, action: choice });
            }

            if (choice === 'stop') {
                const run = latestRun(server, name, task);
                if (!run) throw bad(`no run for ${task}`);
                const key = `${name}:${task}`;
                const controller = controllers.get(key);
                controller?.abort();
                const pid = Number(run.data.pid);
                if (pid && pid !== process.pid && pidAlive(pid)) killTree(pid, false);
                newRunRepository({ DB: server.db }).update(run.id, {
                    state: 'stopped',
                    step: 'stopped',
                    data: { error: null, stalled: null, stalled_at: null },
                    finished: true,
                });
                const issue = server.services.issue.get(name, task);
                if (issue && issue.status === 'blocked')
                    server.services.issue.setStatus(name, task, 'todo', actor ?? undefined);
                server.feed.check(true);
                return successResponse(context, HttpStatusCode.Ok, 'Stopped', { ok: true, action: choice });
            }

            if (choice === 'mark-merged') {
                const run = latestRun(server, name, task);
                if (!run) throw bad(`no run for ${task}`);
                const issue = server.services.issue.get(name, task);
                newRunRepository({ DB: server.db }).update(run.id, {
                    state: 'merged',
                    step: 'marked merged by hand',
                    data: { error: null },
                    finished: true,
                });
                if (issue) {
                    server.services.issue.update(
                        name,
                        task,
                        { status: 'done', blockedReason: null, blockedAt: null },
                        actor ?? undefined
                    );
                }
                const worktree = run.worktree || worktreeFor(project, task);
                const branch = run.branch || undefined;
                if (worktreeExists(project.repo, worktree) || (branch && branchExists(project.repo, branch))) {
                    removeWorktree(project.repo, worktree, branch);
                }
                server.feed.check(true);
                return successResponse(context, HttpStatusCode.Ok, 'Marked merged', { ok: true, action: choice });
            }

            if (choice === 'reverify') {
                const run = latestRun(server, name, task);
                if (!run) throw bad(`no run for ${task}`);
                if (run.state !== 'passed' && run.state !== 'built') {
                    const worktree = run.worktree || worktreeFor(project, task);
                    const branch = run.branch || '';
                    if (!worktree || !worktreeExists(project.repo, worktree) || !branchExists(project.repo, branch)) {
                        throw bad(`${task} has no worktree or branch to re-verify`);
                    }
                    server.db.run('UPDATE runs SET finished_at = NULL WHERE id = ?', [run.id]);
                    newRunRepository({ DB: server.db }).update(run.id, {
                        state: 'built',
                        step: 'awaiting verifier (re-verify)',
                        data: {
                            error: null,
                            error_kind: null,
                            issues: null,
                            verdict: null,
                            gave_up: null,
                            gave_up_reason: null,
                            gave_up_at: null,
                            retry_after: null,
                            requeue_count: 0,
                        },
                    });
                }
                return startBackground(context, name, task, choice, project, (ctx) => verifyTask(ctx, task));
            }

            if (choice === 'merge' || choice === 'retry-merge') {
                return startBackground(context, name, task, choice, project, (ctx) =>
                    mergeTask(ctx, task, { autoFix: true })
                );
            }

            if (choice === 'run-fresh') {
                return startBackground(context, name, task, choice, project, (ctx) =>
                    runTask(ctx, task, { fresh: true })
                );
            }

            if (choice === 'agent-fix') {
                const run = latestRun(server, name, task);
                const note = noteFor(problem, run, project);
                return startBackground(context, name, task, choice, project, (ctx) =>
                    runTask(ctx, task, { resume: true, note })
                );
            }

            if (choice === 'answer') {
                const answer = (parsed.data.message ?? parsed.data.note ?? '').trim();
                if (!answer) throw bad('an answer is required');
                const author = displayName(currentUser(context));
                const made = server.services.issue.comment(name, task, {
                    author,
                    body: answer,
                    authorKind: 'human',
                    authorUserId: actor,
                });
                activity(context, name, task, 'issue.commented', `${author} answered`, {
                    action: choice,
                    commentId: made.id,
                });
                const run = latestRun(server, name, task);
                if (run && run.state === 'waiting') {
                    const claimed = claimWaitingAnswer({
                        db: server.db,
                        run,
                        issueService: server.services.issue,
                        bus: server.bus,
                        actor: actor ?? undefined,
                    });
                    if (!claimed) {
                        server.feed.check(true);
                        return successResponse(context, HttpStatusCode.Accepted, 'Answer recorded', {
                            ok: true,
                            action: choice,
                        });
                    }
                    return startBackground(context, name, task, choice, project, (ctx) =>
                        runTask(ctx, task, { resume: true, answer })
                    );
                }
                return startBackground(context, name, task, choice, project, (ctx) =>
                    runTask(ctx, task, { resume: true, note: answer })
                );
            }

            if (choice === 'resume') {
                const note = parsed.data.note?.trim() || noteFor(problem, latestRun(server, name, task), project);
                return startBackground(context, name, task, choice, project, (ctx) =>
                    runTask(ctx, task, { resume: true, note })
                );
            }

            throw bad(`action ${choice} is not supported`);
        } catch (error) {
            return serverErrorResponse(context, '[ProblemsHttpService][Action]', error);
        }
    }

    return { registerProblemRoutes };
}
