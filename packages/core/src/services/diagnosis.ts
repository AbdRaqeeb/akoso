/**
 * Plain-language diagnosis of why work is stuck, ported from Agent Room's
 * diagnose.py. Every stuck task and every project-level blocker becomes a
 * Problem with evidence, a suggested next step and the actions a person can
 * take. Pure rules over the run/issue repositories, git and run artifacts.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ResolvedProject } from '@akoso/config';
import type { Database } from '@akoso/db';
import { branchExists, currentBranch, git, isClean, predictConflicts, worktreeExists } from '@akoso/git';
import { appError, dataDir, parseIso, pidAlive, tail } from '@akoso/shared';
import { newAgentRepository } from '../repositories/agent';
import { newIssueRepository } from '../repositories/issue';
import { newPortfolioRepository } from '../repositories/portfolio';
import { newRunRepository } from '../repositories/run';
import { type BudgetStatus, DEFAULT_PORTFOLIO } from '../types/budget';
import type {
    DiagnosedCheck,
    Problem,
    ProblemAction,
    ProblemBlocked,
    ProblemDetail,
    ProblemKind,
    ProblemSection,
} from '../types/diagnosis';
import type { Issue } from '../types/issue';
import type { Run } from '../types/run';
import { newBudgetServiceFromDb } from './budget';
import { ACTIVE_STATES } from './pipeline';
import { readPushState } from './push-state';
import { readEvents } from './run';

const TRANSIENT = /limit|quota|rate.?limit|429|timeout|timed out|unavailable|no-route|exceeded|connection|overloaded/i;
const TRANSIENT_KINDS = new Set(['quota', 'rate_limit', 'network', 'timeout']);
const ACCOUNT = /subscription|payment|past due|billing|credit balance|insufficient (funds|credit)/i;
const CONFLICT = /conflict|squash merge failed|CONFLICT \(/i;
const MISSING_CLI = /could not be started|could not start|is it installed and on PATH|command not found|not found/i;

const STALL_AFTER_MS = 10 * 60 * 1000;
const WAITING_STALL_AFTER_MS = 30 * 60 * 1000;

export const ACTION_LABELS: Record<ProblemAction, string> = {
    resolve: 'Resolve conflicts here',
    'agent-fix': 'Let the agent fix it',
    answer: 'Answer and send back',
    'retry-merge': 'Retry merge',
    'mark-merged': 'Mark merged',
    merge: 'Merge',
    resume: 'Resume',
    reverify: 'Re-verify',
    unblock: 'Unblock (retry later)',
    'run-fresh': 'Start over',
    clean: 'Discard work',
    stash: 'Stash changes',
    'commit-base': 'Commit changes',
    push: 'Retry push',
    stop: 'Stop',
    'raise-cap': 'Raise cap',
    'override-once': 'Override once',
    open: 'Open run',
};

export interface DiagnoseProjectInput {
    db: Database;
    project: ResolvedProject;
    /** Project run root: `<root>/<task>/<run id>`. Default `<data>/runs/<project>`. */
    runsRoot?: string;
    /** Is a scheduler loop running for this project? */
    loopAlive?: boolean | (() => boolean);
    /** Clock in milliseconds (tests can advance it). */
    now?: () => number | Date;
}

export interface DiagnoseAllInput {
    db: Database;
    projects: ResolvedProject[];
    runsRoot?: string | ((project: ResolvedProject) => string | undefined);
    loopAlive?: boolean | ((project: string) => boolean);
    now?: () => number | Date;
}

interface RunContext {
    project: ResolvedProject;
    repo: string;
    baseBranch: string;
    baseDirty: boolean;
    nowMs: number;
    loopAlive: boolean;
}

interface WorkingProblem {
    kind: ProblemKind;
    headline: string;
    summary: string;
    next: string;
    actions: ProblemAction[];
    warning?: string;
    blocked?: ProblemBlocked;
    question?: string;
    conflictFiles?: string[];
}

function runsRootOf(project: ResolvedProject, runsRoot?: string): string {
    return runsRoot ?? join(dataDir(), 'runs', project.project);
}

function readTail(path: string, limit = 40000): string {
    if (!path) return '';
    try {
        return readFileSync(path, 'utf8').slice(-limit);
    } catch {
        return '';
    }
}

function artifactPath(run: Pick<Run, 'artifactDir'>, name: string): string {
    return run.artifactDir ? join(run.artifactDir, name) : '';
}

function firstLines(text: string, lines = 6, chars = 600): string {
    const out = (text || '')
        .trim()
        .split(/\r?\n/)
        .filter((line) => line.trim())
        .slice(0, lines)
        .join('\n');
    return out.slice(0, chars);
}

function checksOf(run: Pick<Run, 'data'>): Record<string, DiagnosedCheck> {
    const value = run.data.checks;
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, DiagnosedCheck>) : {};
}

function failedChecks(run: Pick<Run, 'data'>): [string, DiagnosedCheck][] {
    return Object.entries(checksOf(run)).filter(([, info]) => info.state === 'fail');
}

function dedupe<T>(items: T[]): T[] {
    const out: T[] = [];
    for (const item of items) {
        if (!out.includes(item)) out.push(item);
    }
    return out;
}

/** Pull the useful failure reason out of a runner log, like aroom's runners.summarize_error. */
export function summarizeRunnerLog(path: string): string {
    if (!path) return '';
    const lines = tail(path, 400).split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i] as string;
        let obj: Record<string, unknown>;
        try {
            obj = JSON.parse(line) as Record<string, unknown>;
        } catch {
            continue;
        }
        if (!obj || typeof obj !== 'object') continue;
        if (obj.type === 'error') {
            const err = obj.error;
            const message =
                err && typeof err === 'object' ? (err as Record<string, unknown>).message : (err ?? obj.message);
            if (message) return String(message).slice(0, 400);
        }
        if (obj.type === 'rate_limit_event') {
            const info = obj.rate_limit_info as Record<string, unknown> | undefined;
            if (
                info &&
                (info.status === 'rejected' || info.status === 'allowed_warning') &&
                Number(info.utilization ?? 0) >= 1
            ) {
                return 'rate limit reached; wait for the reset or switch models';
            }
        }
        if (obj.type === 'result') {
            const text = String(obj.result ?? '');
            if (obj.is_error || /limit/i.test(text)) return text.slice(0, 400);
        }
        const message = obj.message as Record<string, unknown> | undefined;
        if (obj.type === 'assistant' && message?.model === '<synthetic>') {
            const content = Array.isArray(message.content) ? message.content : [];
            for (const block of content) {
                const b = block as Record<string, unknown>;
                if (b?.type === 'text' && b.text) return String(b.text).slice(0, 400);
            }
        }
    }
    return '';
}

function logError(run: Pick<Run, 'artifactDir'>, role: 'builder' | 'verifier'): string {
    return summarizeRunnerLog(run.artifactDir ? join(run.artifactDir, `${role}.log`) : '');
}

function bestLogError(run: Run): string {
    const hay = `${run.step ?? ''} ${String(run.data.error ?? '')}`.toLowerCase();
    const builder = logError(run, 'builder');
    const verifier = logError(run, 'verifier');
    return hay.includes('verif') ? verifier || builder : builder || verifier;
}

function classifyRun(run: Run, ctx: RunContext, kept: boolean, runError: string): WorkingProblem | undefined {
    const state = run.state;
    const step = String(run.step ?? '');
    const error = String(run.data.error ?? '');
    const errorKind = String(run.data.error_kind ?? '');
    const issues = String(run.data.issues ?? '');
    const logDetail = String(run.data.error_detail ?? '') || runError;
    const combined = `${error} ${logDetail}`;
    const base = String(run.data.base_branch ?? '') || ctx.baseBranch || 'main';
    const failed = failedChecks(run);
    let p: WorkingProblem | undefined;

    if (step.startsWith('merge') || /squash merge/i.test(error)) {
        if (/not clean/i.test(error)) {
            p = {
                kind: 'dirty-base',
                headline: 'Merge waiting: the main checkout has uncommitted changes',
                summary:
                    `The task passed and is ready to merge into \`${base}\`, but the main checkout ` +
                    'has uncommitted changes, so Akoso will not touch it.',
                next: 'Commit or stash the changes in the main checkout, then retry the merge.',
                actions: ['stash', 'commit-base', 'retry-merge'],
            };
        } else if (/commit failed/i.test(error)) {
            p = {
                kind: 'merge-hook',
                headline: 'Merge rejected by a commit hook',
                summary: `Squashing into \`${base}\` worked, but a git hook rejected the commit. The base was reset; the branch still has the work.`,
                next: 'Read the hook output below, fix the cause (often a commit-message rule or a lint hook), then retry the merge.',
                actions: ['agent-fix', 'retry-merge', 'resolve'],
            };
        } else {
            p = {
                kind: 'merge-conflict',
                headline: `Merge conflict with \`${base}\``,
                summary:
                    `The task passed review, but \`${base}\` changed the same lines since the branch was ` +
                    'created, so the squash merge stopped. Nothing was merged; the branch keeps its work.',
                next: 'Resolve the conflicting files here (pick a side or edit), or send it back to the agent to merge the base and fix.',
                actions: ['resolve', 'agent-fix', 'retry-merge', 'mark-merged'],
            };
        }
    } else if (errorKind === 'missing_cli' || MISSING_CLI.test(combined)) {
        const role = /verif/i.test(`${step} ${error}`) ? 'verifier' : 'builder';
        const runner = String(run.data[`${role}_runner`] ?? '') || 'agent';
        p = {
            kind: 'missing-cli',
            headline: 'The agent CLI could not be started',
            summary:
                `The ${role} CLI${runner !== 'agent' ? ` (\`${runner}\`)` : ''} could not be started, so the run stopped ` +
                `before doing any work: ${firstLines(logDetail || error, 2, 240) || 'the command was not found'}. ` +
                'It may not be installed or not be on PATH.',
            next: 'Install that CLI and make sure it is on PATH (or switch the project to another runner in settings), then resume.',
            actions: ['resume', 'run-fresh', 'clean'],
        };
    } else if (ACCOUNT.test(combined)) {
        p = {
            kind: 'quota',
            headline: "The agent's account can't be used (billing or subscription)",
            summary: `The ${String(run.data.builder_runner ?? '') || 'agent'} CLI refused to start, so every task on this runner fails the same way until the account is fixed or the project switches models.`,
            next: "Fix the billing/subscription for that account, or switch the project's builder and verifier to another runner/model (⚙ models), then resume.",
            actions: ['resume', 'unblock'],
        };
    } else if (/budget exceeded/i.test(error)) {
        p = {
            kind: 'budget',
            headline: 'Run stopped at its cost budget',
            summary: `The run used more than the configured budget (${error}).`,
            next: 'Raise `limits.run_budget_usd` for the project, or resume with a cheaper model.',
            actions: ['resume', 'clean'],
        };
    } else if (
        (state === 'failed' || state === 'needs-human') &&
        (TRANSIENT_KINDS.has(errorKind) || TRANSIENT.test(combined))
    ) {
        p = {
            kind: 'quota',
            headline: 'Model quota or rate limit hit',
            summary:
                'The agent CLI stopped because the model refused more requests (quota, rate limit or the model is unavailable). This is not a problem with the task.',
            next: 'Switch the builder/verifier model (⚙ models), or wait for the quota to reset; the supervisor retries automatically.',
            actions: ['resume', 'reverify', 'unblock'],
        };
    } else if (
        step === 'integration check failed' ||
        /conflicts with the current|fails on the current base/i.test(issues)
    ) {
        p = {
            kind: 'integration-failed',
            headline: `Branch breaks when combined with current \`${base}\``,
            summary: `The branch passes alone, but merging the latest \`${base}\` into it fails (conflicts or checks).`,
            next: 'Let the agent merge the base and fix, or resolve the conflicts here.',
            actions: ['agent-fix', 'resolve', 'reverify'],
        };
    } else if (
        step === 'final checks failed' ||
        step === 'checks failed' ||
        (state === 'needs-human' && failed.length > 0)
    ) {
        const names = failed.map(([cmd]) => cmd).join(', ') || 'a check';
        p = {
            kind: 'checks-failed',
            headline: `Checks failing: ${names}`,
            summary: "The project's own checks failed on the branch. The failing output is below.",
            next: 'Send it back to the builder with the failure, or fix it in the worktree and re-verify.',
            actions: ['agent-fix', 'reverify', 'run-fresh', 'clean'],
        };
    } else if (step === 'verification failed' || (state === 'needs-human' && step.startsWith('verifier'))) {
        p = {
            kind: 'verification-failed',
            headline: 'Verifier rejected the work',
            summary: `The verifier read the diff against the acceptance criteria and failed it after ${Number(run.data.round ?? 0) || 0} fix round(s). Its findings are below.`,
            next: 'Send it back to the builder with the findings (add your own guidance if the verifier is wrong), or re-verify after fixing by hand.',
            actions: ['agent-fix', 'reverify', 'run-fresh', 'clean'],
        };
    } else if (
        /produced no commits|made no commits/i.test(`${error} ${issues}`) ||
        (step === 'builder failed' && !error && !issues)
    ) {
        p = {
            kind: 'build-failed',
            headline: 'Builder finished without committing anything',
            summary: `The builder ran ${Number(run.data.round ?? 0) || 1} round(s) but left no commits on the branch, so there is nothing to check or verify. Usually the task was unclear, already done, or the agent got stuck; its notes and the last events are below.`,
            next: "Read the agent's notes. If the work is already in the base, mark the task done; otherwise send it back with clearer guidance or start over.",
            actions: ['agent-fix', 'run-fresh', 'clean'],
        };
    } else if (state === 'failed') {
        const detail = logDetail || error;
        const role = /verif/i.test(`${step} ${error}`) ? 'verifier' : 'builder';
        p = {
            kind: 'build-failed',
            headline: 'The agent run crashed',
            summary: `The ${role} stopped with an error before finishing: ${firstLines(detail, 2, 240) || 'no message'}`,
            next: 'Read the error below. If it is environmental (missing tool, auth), fix that and resume; otherwise resume with guidance or start over.',
            actions: ['resume', 'agent-fix', 'reverify', 'run-fresh', 'clean'],
        };
    } else if (state === 'needs-human') {
        p = {
            kind: 'needs-human',
            headline: `Stopped at: ${step || 'needs a decision'}`,
            summary: 'The pipeline stopped and asked for a decision. Everything it recorded is below.',
            next: 'Read the evidence, then send it back to the agent with guidance or re-verify.',
            actions: ['agent-fix', 'reverify', 'run-fresh', 'clean'],
        };
    } else if (state === 'stopped') {
        p = {
            kind: 'stopped',
            headline: 'Run was stopped',
            summary: `The run was stopped (${step || 'interrupted'}).`,
            next: 'Resume to continue from the existing worktree, or start over.',
            actions: ['resume', 'run-fresh', 'clean'],
        };
    }

    if (!p) return undefined;
    if (!kept) {
        const removed = new Set<ProblemAction>(['resume', 'reverify', 'agent-fix', 'resolve', 'clean']);
        p.actions = p.actions.filter((a) => !removed.has(a));
        if (p.kind !== 'dirty-base') {
            p.actions = [...p.actions.filter((a) => a !== 'retry-merge'), 'run-fresh'];
            p.summary = `${p.summary} The worktree/branch no longer exists, so it can only start over.`;
        }
    }
    if (
        ctx.baseDirty &&
        p.kind !== 'dirty-base' &&
        (p.actions.includes('retry-merge') || p.actions.includes('mark-merged'))
    ) {
        p.warning =
            'The main checkout has uncommitted changes; merging will refuse until they are committed or stashed.';
    }
    return p;
}

function excerptOf(run: Run, p: WorkingProblem): string {
    if (p.question) return p.question;
    if (p.kind === 'verification-failed' || p.kind === 'integration-failed') {
        return firstLines(String(run.data.issues ?? ''));
    }
    if (p.kind === 'checks-failed') {
        for (const [cmd, info] of failedChecks(run)) {
            const log = readTail(info.log ?? '', 3000);
            const last = log.trim().split(/\r?\n/).slice(-5).join('\n');
            return `$ ${cmd}\n${last}`;
        }
    }
    return firstLines(String(run.data.error_detail ?? run.data.error ?? run.data.issues ?? ''));
}

function problemFromRun(
    name: string,
    project: ResolvedProject,
    ctx: RunContext,
    run: Run,
    issue: Issue | undefined,
    blockedInfo: ProblemBlocked | undefined
): Problem | undefined {
    const task = run.task;
    const state = run.state;
    const step = String(run.step ?? '');
    const updated = parseIso(run.updatedAt) ?? 0;
    let stalled = false;
    if ((ACTIVE_STATES as string[]).includes(state)) {
        if (run.data.stalled === true) stalled = true;
        else if (!pidAlive(Number(run.data.pid))) stalled = true;
        else if (updated > 0 && ctx.nowMs / 1000 - updated > STALL_AFTER_MS / 1000) stalled = true;
    }
    if (stalled && (state === 'queued' || state === 'fixing')) {
        stalled = !ctx.loopAlive && updated > 0 && ctx.nowMs / 1000 - updated > WAITING_STALL_AFTER_MS / 1000;
    }
    const stoppedProblem = state === 'stopped' && step !== 'cleaned';
    const waitingQuestion = state === 'waiting';
    const questionText = typeof run.data.question === 'string' ? run.data.question.trim() : '';
    if (
        !waitingQuestion &&
        state !== 'needs-human' &&
        state !== 'failed' &&
        !stoppedProblem &&
        !stalled &&
        !blockedInfo
    ) {
        return undefined;
    }
    if ((state === 'merged' || state === 'passed') && !blockedInfo) return undefined;

    const worktree = run.worktree || '';
    const branch = run.branch || '';
    const kept = Boolean(
        worktree && branch && worktreeExists(project.repo, worktree) && branchExists(project.repo, branch)
    );
    const runError = bestLogError(run);

    let p: WorkingProblem | undefined;
    if (waitingQuestion) {
        p = {
            kind: 'question',
            headline: 'The agent asked a question',
            summary:
                'The run is paused and waiting for a person to reply on the task thread. ' +
                'Your reply resumes the same run in the same worktree and agent session.',
            next: 'Type an answer below (or reply on the task thread); the agent continues with it.',
            actions: ['answer'],
            question: questionText || 'The agent is waiting for a reply.',
        };
    } else if (stalled) {
        const waiting = state === 'queued' || state === 'fixing';
        p = {
            kind: 'stalled',
            headline: waiting ? 'Queued, but no loop is running to pick it up' : `Run looks stuck (${state})`,
            summary: waiting
                ? "It is waiting for a builder, but the project's loop is not running."
                : `The run has been \`${state}\` with no progress for over 10 minutes, or its process died.`,
            next: waiting
                ? 'Start the loop (or the supervisor), or resume this task directly.'
                : 'Stop it and resume, or wait if a long check is running.',
            actions: waiting ? ['resume'] : ['stop', 'resume'],
        };
    } else {
        p = classifyRun(run, ctx, kept, runError);
    }
    if (!p && !blockedInfo) return undefined;
    if (!p) {
        p = {
            kind: 'blocked',
            headline: 'Skipped by the supervisor',
            summary: '',
            next: 'Fix the cause, then unblock so the loop picks it up again.',
            actions: [],
        };
    }
    if (blockedInfo) {
        p.blocked = { reason: blockedInfo.reason, at: blockedInfo.at ?? null };
        p.summary = `${p.summary} The supervisor stopped retrying it: ${firstLines(blockedInfo.reason, 1, 200)}`.trim();
        if (!p.next) p.next = 'Fix the cause, then unblock so the loop picks it up again.';
        if (!p.actions.includes('unblock')) p.actions = [...p.actions, 'unblock'];
    }
    const notes = readTail(artifactPath(run, 'notes.md'), 4000).trim();
    if (notes && (state === 'needs-human' || state === 'failed')) {
        p.question = firstLines(notes, 8, 800);
        if (kept) p.actions = ['answer', ...p.actions];
    }
    p.actions = dedupe<ProblemAction>([...p.actions, 'open']);

    if (
        p.kind === 'merge-conflict' ||
        p.kind === 'integration-failed' ||
        p.kind === 'merge-hook' ||
        CONFLICT.test(String(run.data.error ?? ''))
    ) {
        const base = String(run.data.base_branch ?? '') || project.base_branch || 'main';
        p.conflictFiles = predictConflicts(project.repo, base, branch);
    }

    const primary = p.actions[0] as ProblemAction;
    return {
        id: `${name}:${task}`,
        project: name,
        task,
        kind: p.kind,
        headline: p.headline,
        summary: p.summary,
        next: p.next,
        actions: p.actions,
        primary,
        excerpt: excerptOf(run, p),
        title: String(run.data.title ?? '') || issue?.title || '',
        state: stalled ? 'stalled' : state,
        step: run.step,
        since: run.finishedAt ?? run.updatedAt,
        hasRun: true,
        runId: run.id,
        worktree: run.worktree,
        worktreeExists: worktreeExists(project.repo, worktree),
        branch: run.branch,
        branchExists: branchExists(project.repo, branch),
        artifactDir: run.artifactDir,
        ...(p.conflictFiles !== undefined ? { conflictFiles: p.conflictFiles } : {}),
        ...(p.question ? { question: p.question } : {}),
        ...(p.warning ? { warning: p.warning } : {}),
        ...(p.blocked ? { blocked: p.blocked } : {}),
    };
}

function blockedEntries(issues: Issue[], runs: Run[]): Map<string, ProblemBlocked> {
    const byTask = new Map(runs.map((run) => [run.task, run]));
    const blocked = new Map<string, ProblemBlocked>();
    for (const issue of issues) {
        if (issue.status !== 'blocked') continue;
        const run = byTask.get(issue.key);
        if (run && (run.state === 'needs-human' || run.state === 'failed') && run.data.gave_up !== true) continue;
        const reason =
            issue.blockedReason ??
            (issue.blockedBy.length
                ? `Waiting on ${issue.blockedBy.join(', ')}`
                : 'Blocked in the task source or on the board');
        blocked.set(issue.key, { reason, at: issue.blockedAt ?? issue.updatedAt });
    }
    for (const run of runs) {
        if (run.data.gave_up !== true) continue;
        const reason =
            String(run.data.gave_up_reason ?? '').trim() ||
            String(run.data.error ?? run.data.issues ?? run.step ?? '').trim() ||
            'automatic retries exhausted';
        const at = typeof run.data.gave_up_at === 'string' ? run.data.gave_up_at : run.updatedAt;
        blocked.set(run.task, { reason, at });
    }
    return blocked;
}

function budgetProblem(name: string, status: BudgetStatus): Problem {
    const scope = status.scope;
    const label =
        scope === 'project'
            ? `project ${status.target}`
            : scope === 'agent'
              ? `agent ${status.target}`
              : `portfolio ${status.target}`;
    const task =
        scope === 'project'
            ? '__budget__'
            : scope === 'portfolio'
              ? '__budget_portfolio__'
              : `__budget_agent__:${status.target}`;
    const exceeded = status.state === 'exceeded';
    const spent = `$${status.spendUsd.toFixed(2)}`;
    const cap = `$${status.capUsd.toFixed(2)}`;
    const percent = `${status.percent}%`;
    const headline = exceeded
        ? `Budget exceeded: ${label} reached its monthly cap`
        : `Budget warning: ${label} is at ${percent}`;
    const summary = exceeded
        ? `The ${label} has spent ${spent} of its ${cap} monthly budget in ${status.period} (${percent}). New work in this scope is paused until you raise the cap or approve an override.`
        : `The ${label} has spent ${spent} of its ${cap} monthly budget in ${status.period} (${percent}). New work is not paused yet.`;
    const next = exceeded
        ? 'Raise the monthly cap, or request a one-time override (it goes through approvals).'
        : 'Raise the monthly cap or wait for next month, or new work will pause at 100%.';
    const actions: ProblemAction[] = exceeded ? ['raise-cap', 'override-once'] : ['raise-cap'];
    return {
        id: `${name}:${task}`,
        project: name,
        task,
        kind: 'budget',
        state: exceeded ? 'exceeded' : 'warning',
        headline,
        summary,
        next,
        actions,
        primary: 'raise-cap',
        excerpt: `scope: ${scope} · target: ${status.target} · period: ${status.period} · spend: ${spent} · cap: ${cap} · ${percent}`,
        since: null,
        hasRun: false,
        budget: {
            budgetId: status.id,
            scope,
            target: status.target,
            period: status.period,
            spendUsd: status.spendUsd,
            capUsd: status.capUsd,
            percent: status.percent,
            state: exceeded ? 'exceeded' : 'warning',
        },
    };
}

export function diagnoseProject(input: DiagnoseProjectInput): Problem[] {
    const { db, project } = input;
    const name = project.project;
    const repo = project.repo;
    const nowValue = input.now ? input.now() : Date.now();
    const nowMs = nowValue instanceof Date ? nowValue.getTime() : nowValue;
    const loopValue = typeof input.loopAlive === 'function' ? input.loopAlive() : input.loopAlive;
    const clean = isClean(repo);
    const ctx: RunContext = {
        project,
        repo,
        baseBranch: project.base_branch || 'main',
        baseDirty: !clean.clean,
        nowMs,
        loopAlive: Boolean(loopValue),
    };

    const issues = newIssueRepository({ DB: db }).list({ project: name });
    const issueByKey = new Map(issues.map((issue) => [issue.key, issue]));
    const runs = newRunRepository({ DB: db }).latestPerTask(name);
    const blocked = blockedEntries(issues, runs);
    const seen = new Set<string>();
    const problems: Problem[] = [];

    for (const run of runs) {
        if (!run.task) continue;
        const task = run.task;
        const problem = problemFromRun(name, project, ctx, run, issueByKey.get(task), blocked.get(task));
        if (!problem) continue;
        problems.push(problem);
        seen.add(task);
    }

    for (const [task, info] of blocked) {
        if (seen.has(task)) continue;
        const reason = info.reason;
        const kind: ProblemKind = CONFLICT.test(reason) ? 'merge-conflict' : 'blocked';
        const issue = issueByKey.get(task);
        problems.push({
            id: `${name}:${task}`,
            project: name,
            task,
            title: issue?.title ?? '',
            kind,
            state: 'blocked',
            headline: 'Skipped by the supervisor',
            summary: `The supervisor will not pick this task up: ${firstLines(reason, 2, 300) || 'no reason recorded'}`,
            next: 'Unblock it to let the loop retry, or start it over from scratch.',
            actions: ['unblock', 'run-fresh'],
            primary: 'unblock',
            excerpt: firstLines(reason),
            since: info.at ?? null,
            hasRun: false,
            blocked: { reason, at: info.at ?? null },
        });
    }

    if (ctx.baseDirty) {
        const changes = clean.status.split(/\r?\n/).filter((line) => line.trim()).length;
        const branch = currentBranch(repo) || ctx.baseBranch;
        problems.push({
            id: `${name}:__base__`,
            project: name,
            task: '',
            kind: 'dirty-base',
            state: 'blocked',
            headline: 'Main checkout has uncommitted changes',
            summary: `${changes || 'Some'} file(s) changed in the main checkout on \`${branch}\`. New runs and merges refuse to start until the checkout is clean.`,
            next: 'Commit the changes if they are yours to keep, or stash them (recoverable with `git stash pop`).',
            actions: ['stash', 'commit-base'],
            primary: 'commit-base',
            excerpt: '',
            since: null,
            hasRun: false,
        });
    }

    const push = project.push.enabled ? readPushState(runsRootOf(project, input.runsRoot)) : undefined;
    if (push?.enabled && push.ok === false) {
        const remote = push.remote || project.push.remote || 'origin';
        problems.push({
            id: `${name}:__push__`,
            project: name,
            task: '',
            kind: 'push-failed',
            state: 'blocked',
            headline: `Push to ${remote} failed`,
            summary: 'Merges are committed locally but not on GitHub.',
            next: 'Read the error (often auth or a diverged remote branch), fix it, then retry the push.',
            actions: ['push'],
            primary: 'push',
            excerpt: firstLines(String(push.error ?? '')),
            since: push.checked ?? null,
            hasRun: false,
        });
    }

    const relevantAgents = new Set<string>();
    for (const issue of issues) {
        if (issue.assignee?.trim()) relevantAgents.add(issue.assignee.trim());
    }
    for (const agent of newAgentRepository({ DB: db }).list(name)) relevantAgents.add(agent.name);
    const budgetStatuses = newBudgetServiceFromDb({ DB: db }).status(nowMs);
    const portfolioRepo = newPortfolioRepository({ DB: db });
    const projectPortfolio = portfolioRepo.projectPortfolio(name) ?? DEFAULT_PORTFOLIO;
    for (const budget of budgetStatuses) {
        if (!budget.enabled) continue;
        if (budget.state !== 'warning' && budget.state !== 'exceeded') continue;
        const budgetPortfolio = budget.scope === 'portfolio' ? portfolioRepo.findByTarget(budget.target)?.id : null;
        const matches =
            (budget.scope === 'project' && budget.target === name) ||
            (budget.scope === 'portfolio' &&
                (budget.target === projectPortfolio ||
                    budgetPortfolio === projectPortfolio ||
                    (projectPortfolio === DEFAULT_PORTFOLIO && budget.target === DEFAULT_PORTFOLIO))) ||
            (budget.scope === 'agent' && relevantAgents.has(budget.target));
        if (matches) problems.push(budgetProblem(name, budget));
    }

    const order: Partial<Record<ProblemKind, number>> = {
        question: 0,
        'merge-conflict': 0,
        'dirty-base': 1,
        'verification-failed': 2,
        'checks-failed': 3,
        budget: 4,
    };
    problems.sort(
        (a, b) =>
            (order[a.kind] ?? 5) - (order[b.kind] ?? 5) || String(a.since ?? '').localeCompare(String(b.since ?? ''))
    );
    return problems;
}

export function diagnoseAll(input: DiagnoseAllInput): Problem[] {
    const out: Problem[] = [];
    for (const project of input.projects) {
        const runsRoot = typeof input.runsRoot === 'function' ? input.runsRoot(project) : input.runsRoot;
        const loopAlive =
            typeof input.loopAlive === 'function'
                ? () => (input.loopAlive as (name: string) => boolean)(project.project)
                : input.loopAlive;
        out.push(...diagnoseProject({ db: input.db, project, runsRoot, loopAlive, now: input.now }));
    }
    return out;
}

export function getProblem(input: DiagnoseProjectInput, id: string): Problem | undefined {
    return diagnoseProject(input).find((problem) => problem.id === id);
}

function addSection(
    sections: ProblemSection[],
    label: string,
    text: string,
    kind: ProblemSection['kind'] = 'text'
): void {
    const trimmed = (text || '').trim();
    if (trimmed) sections.push({ label, text: trimmed, kind });
}

function fullProblem(input: DiagnoseProjectInput, problem: Problem, run: Run | undefined): ProblemDetail {
    const { project } = input;
    const repo = project.repo;
    const sections: ProblemSection[] = [];
    let conflictFiles = problem.conflictFiles;

    if (problem.kind === 'dirty-base' && !problem.task) {
        addSection(sections, 'Changed files in the main checkout', git(repo, 'status', '--short').stdout, 'code');
        addSection(sections, 'Diff summary', git(repo, 'diff', '--stat').stdout, 'code');
    }
    if (problem.kind === 'push-failed') {
        const push = readPushState(runsRootOf(project, input.runsRoot));
        addSection(sections, 'Push error', String(push?.error ?? ''), 'code');
    }
    if (problem.blocked) {
        addSection(sections, 'Why the supervisor blocked it', problem.blocked.reason, 'code');
    }
    if (problem.kind === 'budget' && problem.budget) {
        const b = problem.budget;
        addSection(
            sections,
            'Budget details',
            `scope: ${b.scope}\ntarget: ${b.target}\nperiod: ${b.period}\nspend: $${b.spendUsd.toFixed(2)}\ncap: $${b.capUsd.toFixed(2)}\npercent: ${b.percent}%\nstate: ${b.state}`,
            'code'
        );
    }

    if (run) {
        const directory = run.artifactDir ?? '';
        const base = String(run.data.base_branch ?? '') || project.base_branch || 'main';
        const notes = readTail(directory ? join(directory, 'notes.md') : '', 20000);
        if (problem.question) addSection(sections, 'Question', problem.question);
        addSection(sections, "The agent's notes / question", notes);
        if (
            problem.kind === 'merge-conflict' ||
            problem.kind === 'integration-failed' ||
            problem.kind === 'merge-hook' ||
            CONFLICT.test(String(run.data.error ?? ''))
        ) {
            const files = predictConflicts(repo, base, run.branch ?? '');
            conflictFiles = files;
            addSection(
                sections,
                `Files that conflict with ${base}`,
                files.length
                    ? files.join('\n')
                    : `No conflicts now: \`${base}\` and the branch merge cleanly. Retry the merge.`,
                'code'
            );
        }
        const issues = String(run.data.issues ?? '');
        if (issues.trim() && !String(run.data.error ?? '').includes(issues.trim())) {
            addSection(sections, 'Verifier findings', issues);
        }
        const verify = readTail(directory ? join(directory, 'verify.md') : '', 30000);
        if (verify.trim() && verify.trim() !== issues.trim()) {
            addSection(sections, 'verify.md (full)', verify);
        }
        for (const [cmd, info] of failedChecks(run)) {
            addSection(sections, `Failing check: ${cmd}`, readTail(info.log ?? '', 12000), 'code');
        }
        addSection(sections, 'Error', String(run.data.error ?? ''), 'code');
        for (const role of ['builder', 'verifier'] as const) {
            const detail = logError(run, role);
            if (detail && !String(run.data.error ?? '').includes(detail)) {
                addSection(sections, `${role[0]?.toUpperCase()}${role.slice(1)} log: last error`, detail, 'code');
            }
        }
        const events = readEvents(directory).slice(-25);
        addSection(
            sections,
            'Recent events',
            events
                .map((e) => `${(e.ts || '').slice(11, 19)}  ${String(e.actor ?? '').padEnd(12, ' ')} ${e.text}`)
                .join('\n'),
            'code'
        );
        const facts = [
            `state: ${run.state} · step: ${run.step ?? ''}`,
            `branch: ${run.branch ?? ''} → ${base}`,
            `worktree: ${run.worktree ?? ''} (${run.worktree && worktreeExists(repo, run.worktree) ? 'exists' : 'missing'})`,
            `builder: ${String(run.data.builder_runner ?? '') || 'agent'}/${String(run.data.builder_model ?? '') || 'default'} · verifier: ${String(run.data.verifier_runner ?? '') || 'agent'}/${String(run.data.verifier_model ?? '') || 'default'}`,
            `rounds: ${Number(run.data.round ?? 0) || 0} · requeues: ${Number(run.data.requeue_count ?? 0) || 0} · cost: $${Number(run.costUsd ?? 0).toFixed(2)}`,
        ];
        addSection(sections, 'Run facts', facts.join('\n'), 'code');
    }

    const labels: Record<string, string> = {};
    for (const action of problem.actions) labels[action] = ACTION_LABELS[action] ?? action;
    return {
        ...problem,
        ...(conflictFiles !== undefined ? { conflictFiles } : {}),
        sections,
        labels,
    };
}

export function problemDetail(input: DiagnoseProjectInput, id: string): ProblemDetail {
    const problem = getProblem(input, id);
    if (!problem) {
        throw appError('problem/not-found', `no problem ${id} in ${input.project.project}`);
    }
    const run =
        problem.hasRun && problem.task
            ? newRunRepository({ DB: input.db }).list({
                  project: input.project.project,
                  task: problem.task,
                  limit: 1,
              })[0]
            : undefined;
    return fullProblem(input, problem, run);
}

export function agentFixNote(
    problem: Pick<Problem, 'kind'>,
    run: Pick<Run, 'data' | 'artifactDir' | 'branch'> | undefined | null,
    cfg?: { base_branch?: string }
): string {
    const base = String(run?.data.base_branch ?? '') || cfg?.base_branch || 'main';
    const kind = problem.kind;
    if (kind === 'merge-conflict' || kind === 'integration-failed') {
        return (
            `The branch conflicts with \`${base}\`. In the worktree run \`git merge ${base}\`, resolve every ` +
            "conflict keeping both the task's behaviour and the base's changes, keep the acceptance " +
            'criteria and tests green, and commit the merge.'
        );
    }
    if (kind === 'merge-hook') {
        return 'A commit hook rejected the merge commit. Read the hook output in the issues below, fix the cause on the branch, and commit.';
    }
    if (kind === 'checks-failed') {
        const logs: string[] = [];
        for (const [cmd, info] of failedChecks(run ?? { data: {} })) {
            const lines = readTail(info.log ?? '', 6000)
                .trim()
                .split(/\r?\n/)
                .slice(-60)
                .join('\n');
            logs.push(`$ ${cmd}\n${lines}`);
        }
        return `These checks fail on the branch. Fix the cause (not the test) and commit:\n\n${logs.join('\n\n')}`;
    }
    return '';
}
