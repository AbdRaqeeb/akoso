/**
 * One task, end to end (ported from Agent Room's run_task / merge_run):
 *
 *   worktree → setup → research? → brief → [builder → checks → verifier]×rounds
 *   → final checks (if the verifier changed the tree) → integration gate
 *   → passed → (auto) squash merge → issue done + source written back → push
 *
 * The run's state lives in `runs`; the issue's status follows it so the card
 * moves on the board. Problems a person must look at end in `needs-human`
 * (issue blocked, with the reason posted to the issue's thread).
 */

import { existsSync, mkdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import type { AgentRole, McpConfig, RunnerAdapter } from '@akoso/adapter-sdk';
import { DEFAULT_SESSION_MAX_AGE_MIN, type ResolvedProject } from '@akoso/config';
import type { Database, IssueStatus } from '@akoso/db';
import {
    abortMerge,
    addWorktree,
    branchExists,
    branchFor,
    commitCount,
    diff,
    diffStat,
    git,
    isClean,
    mergeBase,
    pushFastForward,
    removeWorktree,
    rev,
    squashMerge,
    worktreeExists,
} from '@akoso/git';
import { appError, dataDir, isAppError, nowIso, parseIso, pidAlive, readJson, slug } from '@akoso/shared';
import { answerPrompt, builderPrompt, researcherPrompt, stagePrompt, verifierPrompt } from '../pipeline/prompts';
import {
    type CheckResult,
    checkCommands,
    commitMessage,
    commitVerifierChanges,
    copyEnvFiles,
    execute,
    existingResearch,
    failedCheckLogs,
    integrationGate,
    needsE2e,
    parseVerify,
    policyStageFile,
    researchNeeded,
    selectPolicyStages,
    writeBrief,
} from '../pipeline/steps';
import { createRepositories } from '../repositories';
import { newActivityRepository } from '../repositories/activity';
import { newAgentRepository } from '../repositories/agent';
import { newAgentSessionRepository } from '../repositories/agent-session';
import { newApprovalRepository } from '../repositories/approval';
import { lockOwner } from '../repositories/issue';
import { newRunRepository } from '../repositories/run';
import type { Agent } from '../types/agent';
import { pipelineError, pipelineErrorKind } from '../types/errors';
import type { Issue } from '../types/issue';
import type {
    MergeOptions,
    PipelineContext,
    RunControl,
    RunState,
    RunTaskOptions,
    VerifyTaskOptions,
} from '../types/pipeline';
import type { Run } from '../types/run';
import type { SecretMasker } from '../types/secret';
import type { TelemetryAttributes, TelemetrySpanContext, TelemetrySpanHandle } from '../types/telemetry';
import { newAgentService } from './agent';
import { newAgentSessionService } from './agent-session';
import { newGoalServiceFromDb } from './goal';
import { newIssueService, newIssueServiceFromDb } from './issue';
import { recordPushState } from './push-state';
import { appendEvent, newRunService, runAgentSession } from './run';
import { newSecretMasker, newSecretServiceFromDb } from './secret';
import { writeBackDone } from './sync';

export const ACTIVE_STATES: RunState[] = [
    'queued',
    'briefing',
    'researching',
    'building',
    'checking',
    'verifying',
    'fixing',
    'merging',
];

/** Where each run state puts the issue on the board. */
export const ISSUE_STATUS_FOR: Record<RunState, IssueStatus> = {
    queued: 'in_progress',
    briefing: 'in_progress',
    researching: 'in_progress',
    building: 'in_progress',
    checking: 'in_progress',
    fixing: 'in_progress',
    verifying: 'in_review',
    built: 'in_review',
    passed: 'in_review',
    merging: 'in_review',
    merged: 'done',
    'needs-human': 'blocked',
    waiting: 'in_review',
    failed: 'blocked',
    stopped: 'todo',
};

/**
 * Failures that are about the model or the network, not the task: they
 * rotate models or wait instead of spending the task's retries.
 */
export const TRANSIENT =
    /limit|quota|rate.?limit|429|timeout|timed out|unavailable|no-route|exceeded|connection|overloaded/i;
const TRANSIENT_KINDS = new Set(['quota', 'rate_limit', 'network', 'timeout']);

export function isTransient(run: Pick<Run, 'data'>): boolean {
    if (TRANSIENT_KINDS.has(String(run.data.error_kind ?? ''))) return true;
    return TRANSIENT.test(String(run.data.error ?? ''));
}

const runsRootOf = (ctx: PipelineContext) => ctx.runsRoot ?? join(dataDir(), 'runs', ctx.project.project);
export const worktreeFor = (project: ResolvedProject, key: string) => join(project.worktree_root, slug(key));

function spanParent(span: TelemetrySpanHandle | undefined): TelemetrySpanContext | undefined {
    return span?.traceId && span.spanId ? { traceId: span.traceId, spanId: span.spanId } : undefined;
}

function baseSpanAttributes(run: Pick<Run, 'project' | 'task' | 'id' | 'kind'>): TelemetryAttributes {
    return {
        'akoso.project': run.project,
        'akoso.task': run.task,
        'akoso.run.id': run.id,
        'akoso.run.kind': run.kind,
    };
}

/** Shared plumbing for one run: state changes, events, the issue's card. */
export function newRunControl(
    ctx: PipelineContext,
    initialRun: Run,
    masker: SecretMasker = newSecretMasker({}),
    span?: TelemetrySpanHandle
): RunControl {
    const repo = createRepositories(ctx.db);
    const issues = newIssueService(repo, { bus: ctx.bus });
    const runService = newRunService(repo);
    const dir = initialRun.artifactDir as string;
    let run = initialRun;

    const control: RunControl = {
        ctx,
        runs: runService,
        issues,
        get run() {
            return run;
        },
        set run(next) {
            run = next;
        },
        dir,
        ...(span ? { span } : {}),
        get data() {
            return run.data;
        },
        maskText(text) {
            return masker.text(text);
        },
        event(actor, kind, text) {
            const safe = masker.text(text);
            appendEvent(dir, { actor, kind, text: safe });
            ctx.log?.(masker.text(`${run.task} ${actor}: ${safe}`));
        },
        save(data) {
            run = runService.update(run.id, { data: masker.data(data) as Record<string, unknown> });
        },
        state(to, step, data = {}, finished = false) {
            const from = run.state;
            run = runService.update(run.id, {
                state: to,
                step: step === null ? null : masker.text(step),
                data: masker.data(data) as Record<string, unknown>,
                finished,
            });
            if (from !== to) {
                void ctx.bus?.emit({
                    type: 'run.state_changed',
                    project: run.project,
                    task: run.task,
                    runId: run.id,
                    from,
                    to,
                });
                control.moveCard(ISSUE_STATUS_FOR[to]);
            }
            if (finished) {
                void ctx.bus?.emit({
                    type: 'run.finished',
                    project: run.project,
                    task: run.task,
                    runId: run.id,
                    state: to,
                    costUsd: run.costUsd,
                });
            }
        },
        moveCard(status) {
            const issue = issues.get(run.project, run.task);
            if (issue && issue.status !== status && issue.status !== 'cancelled')
                issues.setStatus(issue.project, issue.key, status, ctx.actor);
        },
        say(body) {
            if (issues.get(run.project, run.task)) {
                issues.comment(run.project, run.task, {
                    author: 'akoso',
                    authorKind: 'system',
                    body: masker.text(body),
                    runId: run.id,
                });
            }
        },
        overBudget() {
            run = runService.get(run.id) as Run;
            return run.costUsd > ctx.project.limits.run_budget_usd;
        },
    };
    return control;
}

function agentFor(ctx: PipelineContext, role: AgentRole, overrides: RunTaskOptions['overrides'], issue?: Issue) {
    const service = newAgentService({ agents: newAgentRepository({ DB: ctx.db }) });
    const ref = { name: ctx.project.project, path: ctx.project.repo };
    let spec = ctx.project.agents[role] ?? { runner: 'claude', model: '', timeout_min: 45 };
    let named: Agent | undefined;
    if (role === 'builder' && issue?.assignee) {
        const assigned = service.get(ref, issue.assignee);
        if (assigned) {
            named = assigned;
            spec = { runner: assigned.runner, model: assigned.model, timeout_min: assigned.timeoutMin };
        }
    }
    const roleAgent = named ? undefined : service.forRole(ref, role);
    const instructions = named ?? (roleAgent?.source === 'file' ? roleAgent : undefined);
    const override = overrides?.[role] ?? {};
    const runner: RunnerAdapter = ctx.registry.runner(override.runner || spec.runner);
    return {
        runner,
        model: override.model || spec.model || undefined,
        timeoutMs: spec.timeout_min * 60_000,
        name: instructions?.name ?? role,
        instructions: instructions?.instructions ?? '',
        skills: named?.skills ?? roleAgent?.skills ?? [],
        mcp: named?.mcp ?? roleAgent?.mcp ?? {},
    };
}

function withAgentInstructions(prompt: string, agent: { name: string; instructions: string }): string {
    const text = agent.instructions.trim();
    if (!text) return prompt;
    return `## Agent instructions: ${agent.name}\n\n${text}\n\n---\n\n${prompt}`;
}

/** True while the latest row for this run is waiting on an `akoso agent ask` reply. */
export function runIsWaiting(db: Database, runId: number): boolean {
    return newRunRepository({ DB: db }).get(runId)?.state === 'waiting';
}

function throwIfWaiting(db: Database, runId: number): void {
    if (runIsWaiting(db, runId)) {
        throw appError('pipeline/waiting', 'waiting for a person to answer the question');
    }
}

function sessionIdFor(run: Run | undefined, role: AgentRole): string | undefined {
    if (!run) return undefined;
    const roleValue = run.data[`${role}_session`];
    if (typeof roleValue === 'string' && roleValue.trim()) return roleValue.trim();
    const direct = run.data.session_id;
    if (typeof direct === 'string' && direct.trim()) return direct.trim();
    return undefined;
}

function sessionMaxAgeMin(project: ResolvedProject): number {
    const value = Number(project.limits.session_max_age_min);
    return Number.isFinite(value) ? value : DEFAULT_SESSION_MAX_AGE_MIN;
}

function runSessionId(db: Database, runId: number, role: AgentRole): string | undefined {
    const data = newRunRepository({ DB: db }).get(runId)?.data;
    if (!data) return undefined;
    const roleValue = data[`${role}_session`];
    if (typeof roleValue === 'string' && roleValue.trim()) return roleValue.trim();
    const direct = data.session_id;
    if (typeof direct === 'string' && direct.trim()) return direct.trim();
    return undefined;
}

function runUpdatedMs(run: Pick<Run, 'updatedAt'>): number | undefined {
    const seconds = parseIso(run.updatedAt);
    return seconds === null ? undefined : seconds * 1000;
}

interface ExecuteSessionSpec {
    role: AgentRole;
    agentName: string;
    runner: RunnerAdapter;
    model?: string;
    prompt: string;
    cwd: string;
    timeoutMs: number;
    env: Record<string, string>;
    resume: boolean;
    skills: string[];
    mcp?: McpConfig;
    fallbackSessionId?: string;
    fallbackUpdatedMs?: number;
}

async function executeSession(c: RunControl, spec: ExecuteSessionSpec) {
    const db = c.ctx.db;
    const telemetry = c.ctx.telemetry;
    const attributes: TelemetryAttributes = {
        ...baseSpanAttributes(c.run),
        'akoso.agent.role': spec.role,
        'akoso.agent.name': spec.agentName,
        'akoso.runner': spec.runner.id,
        'akoso.round': Number(c.data.round ?? 1),
        ...(spec.model ? { 'akoso.model': spec.model } : {}),
    };
    const span = telemetry?.startSpan({
        name: 'akoso.session',
        parent: spanParent(c.span),
        attributes,
    });
    try {
        const sessions = newAgentSessionService({
            agentSessions: newAgentSessionRepository({ DB: db }),
        });
        const issueKey = c.run.kind === 'heartbeat' ? '' : c.run.task;
        const outcome = await sessions.runWithResume({
            project: c.run.project,
            agent: spec.agentName,
            issueKey,
            maxAgeMin: sessionMaxAgeMin(c.ctx.project),
            runner: spec.runner.id,
            model: spec.model ?? '',
            resume: spec.resume,
            canResume: spec.runner.capabilities.resume,
            fallbackSessionId: spec.fallbackSessionId,
            fallbackUpdatedMs: spec.fallbackUpdatedMs,
            nowMs: Date.now(),
            signal: c.ctx.signal,
            run: async (resumeSession) => {
                const result = await runAgentSession(db, {
                    run: c.run,
                    role: spec.role,
                    agent: spec.agentName,
                    runner: spec.runner,
                    model: spec.model,
                    prompt: spec.prompt,
                    cwd: spec.cwd,
                    skills: spec.skills,
                    projectPath: c.ctx.project.repo,
                    artifactDir: c.dir,
                    extraDirs: [c.ctx.project.repo],
                    timeoutMs: spec.timeoutMs,
                    env: spec.env,
                    mcp: spec.mcp,
                    resumeSession,
                    signal: c.ctx.signal,
                    host: { envScript: c.ctx.project.isolation.env_script || undefined },
                    onEvent: c.ctx.log ? (e) => c.ctx.log?.(`${c.run.task} ${e.actor}: ${e.text}`) : undefined,
                });
                const waiting = runIsWaiting(db, c.run.id);
                return {
                    // A question stops the process on purpose; its session is still usable.
                    result: waiting ? { ...result, ok: true, error: undefined } : result,
                    observedSessionId: runSessionId(db, c.run.id, spec.role),
                };
            },
        });
        // `akoso agent ask` pauses the run in the database from inside the agent
        // process; leave it waiting instead of continuing the pipeline.
        throwIfWaiting(db, c.run.id);
        const result = outcome.result;
        const model = spec.model || result.usage.model;
        const usageAttributes: TelemetryAttributes = {
            ...attributes,
            ...(model ? { 'akoso.model': model } : {}),
        };
        span?.setAttributes({
            ...usageAttributes,
            'akoso.outcome': result.ok ? 'ok' : 'error',
            'akoso.exit_code': result.exitCode,
            ...(result.error?.kind ? { 'akoso.error.kind': result.error.kind } : {}),
            'akoso.session.attempts': outcome.attempts,
            'akoso.session.resumed': outcome.resumed,
            'akoso.session.fell_back': outcome.fellBack,
        });
        span?.setStatus(
            result.ok ? 'ok' : 'error',
            result.ok ? undefined : c.maskText(result.error?.message ?? `exit ${result.exitCode}`).slice(0, 300)
        );
        if (telemetry?.enabled) telemetry.recordUsage(result.usage, usageAttributes);
        return result;
    } catch (error) {
        span?.setAttributes({ 'akoso.outcome': 'error' });
        span?.setStatus('error', c.maskText(error instanceof Error ? error.message : String(error)).slice(0, 300));
        throw error;
    } finally {
        span?.end();
    }
}

async function session(
    c: RunControl,
    role: AgentRole,
    prompt: string,
    cwd: string,
    opts: RunTaskOptions,
    extra: Record<string, string> = {},
    sessionOpts: { resume?: boolean; fallbackSessionId?: string; fallbackUpdatedMs?: number } = {}
) {
    const issue = c.issues.get(c.run.project, c.run.task) ?? undefined;
    const agent = agentFor(c.ctx, role, opts.overrides, issue);
    return executeSession(c, {
        role,
        agentName: agent.name,
        runner: agent.runner,
        model: agent.model,
        prompt: withAgentInstructions(prompt, agent),
        cwd,
        timeoutMs: agent.timeoutMs,
        env: { AKOSO_ROUND: String(c.data.round ?? 1), AKOSO_AGENT: agent.name, ...extra },
        resume: sessionOpts.resume === true,
        skills: agent.skills,
        mcp: agent.mcp,
        fallbackSessionId: sessionOpts.fallbackSessionId,
        fallbackUpdatedMs: sessionOpts.fallbackUpdatedMs,
    });
}

async function namedSession(
    c: RunControl,
    agent: Agent,
    role: string,
    prompt: string,
    cwd: string,
    opts: RunTaskOptions,
    extra: Record<string, string> = {}
) {
    const override = opts.overrides?.verifier ?? {};
    const runner = c.ctx.registry.runner(override.runner || agent.runner);
    return executeSession(c, {
        role,
        agentName: agent.name,
        runner,
        model: override.model || agent.model || undefined,
        prompt: withAgentInstructions(prompt, agent),
        cwd,
        timeoutMs: agent.timeoutMin * 60_000,
        env: { AKOSO_ROUND: String(c.data.round ?? 1), AKOSO_AGENT: agent.name, ...extra },
        resume: false,
        skills: agent.skills,
        mcp: agent.mcp,
    });
}

async function runChecks(c: RunControl, worktree: string, includeE2e: boolean, actor = 'checks'): Promise<boolean> {
    const commands = checkCommands(c.ctx.project, includeE2e);
    const checks: Record<string, CheckResult> = {};
    c.save({ checks });
    if (!commands.length) return true;
    c.state('checking', 'checks');
    for (const [i, command] of commands.entries()) {
        const log = join(c.dir, 'checks', `${i + 1}-${slug(command)}.log`);
        const span = c.ctx.telemetry?.startSpan({
            name: 'akoso.check',
            parent: spanParent(c.span),
            attributes: {
                ...baseSpanAttributes(c.run),
                'akoso.check.index': i + 1,
                'akoso.check.count': commands.length,
                'akoso.check.command': c.maskText(command).slice(0, 200),
            },
        });
        let code = -1;
        let durationS = 0;
        try {
            c.event(actor, 'log', `$ ${command}`);
            const done = await execute(
                c.ctx.project,
                worktree,
                command,
                log,
                c.ctx.project.commands.check_timeout_min,
                c.ctx.signal,
                c.maskText
            );
            code = done.code;
            durationS = done.durationS;
        } catch (error) {
            span?.setAttributes({ 'akoso.check.state': 'error' });
            span?.setStatus('error', c.maskText(error instanceof Error ? error.message : String(error)).slice(0, 300));
            throw error;
        } finally {
            if (!span?.ended) {
                const state = code === 0 ? 'pass' : 'fail';
                span?.setAttributes({
                    'akoso.check.state': state,
                    'akoso.check.exit_code': code,
                    'akoso.check.duration_s': durationS,
                });
                if (code !== 0) span?.setStatus('error');
                else span?.setStatus('ok');
                span?.end();
            }
        }
        const state = code === 0 ? 'pass' : 'fail';
        checks[command] = { state, exit: code, durationS, log };
        c.save({ checks });
        c.event(actor, state === 'pass' ? 'log' : 'warn', `${state} ${command} (${durationS}s)`);
        if (code !== 0) return false;
    }
    return true;
}

async function tracedIntegrationGate(c: RunControl, worktree: string): Promise<{ ok: boolean; detail: string }> {
    const span = c.ctx.telemetry?.startSpan({
        name: 'akoso.integration',
        parent: spanParent(c.span),
        attributes: baseSpanAttributes(c.run),
    });
    try {
        const gate = await integrationGate(
            c.ctx.project,
            worktree,
            join(c.dir, 'pre-merge'),
            (t) => c.event('integration', 'log', t),
            c.ctx.signal,
            c.maskText
        );
        span?.setAttributes({ 'akoso.integration.ok': gate.ok });
        span?.setStatus(gate.ok ? 'ok' : 'error');
        return gate;
    } catch (error) {
        span?.setStatus('error', c.maskText(error instanceof Error ? error.message : String(error)).slice(0, 300));
        throw error;
    } finally {
        span?.end();
    }
}

async function research(
    c: RunControl,
    issue: Issue,
    worktree: string,
    opts: RunTaskOptions
): Promise<string | undefined> {
    const project = c.ctx.project;
    if (!researchNeeded(project, issue)) return undefined;
    const found = existingResearch(project, worktree, issue.key);
    if (found) {
        c.event('researcher', 'log', `using existing ${found}`);
        return found;
    }
    const output = join(worktree, project.research.dir, `${slug(issue.key)}-${slug(issue.title).slice(0, 50)}.md`);
    // Forward slashes on every platform: this path goes into prompts, the brief and git.
    const rel = relative(worktree, output).split(sep).join('/');
    mkdirSync(join(worktree, project.research.dir), { recursive: true });
    c.state('researching', 'research', { research: rel });
    c.event('akoso', 'log', `researching ${issue.key} → ${rel}`);
    const question = [
        `What do we need to know to implement ${issue.key} — ${issue.title}?`,
        '',
        `Task context:\n${issue.body.slice(0, 3000)}`,
        '',
        'Focus on the vendor APIs, limits, costs and risks this task depends on. If the task does not need a vendor, research the library/API it uses and say so.',
    ].join('\n');
    const result = await session(
        c,
        'researcher',
        researcherPrompt({ PROJECT: project.project, QUESTION: question, REPO: worktree, OUTPUT: output }),
        worktree,
        opts,
        { AKOSO_RESEARCH_OUTPUT: output }
    );
    if (!result.ok || !existsSync(output)) {
        const message = 'the researcher did not produce a note';
        c.event('researcher', 'warn', message);
        if (project.research.required) throw pipelineError(message);
        return undefined;
    }
    git(worktree, 'add', '--', rel);
    git(worktree, 'commit', '-m', `docs: research for ${issue.key}`);
    c.event('researcher', 'log', `wrote ${rel}`);
    return rel;
}

function latestRun(db: Database, project: string, key: string): Run | undefined {
    return newRunRepository({ DB: db }).list({ project, task: key, limit: 1 })[0];
}

export interface VerifyStageResult {
    name: string;
    label: string;
    file: string;
    verdict: 'PASS' | 'FAIL';
    issues?: string;
}

interface VerificationInput {
    c: RunControl;
    key: string;
    worktree: string;
    branch: string;
    baseSha: string;
    round: number;
    includeE2e: boolean;
    brief: string;
    researchPath?: string;
    overrides?: RunTaskOptions['overrides'];
}

interface VerificationOutcome {
    verdict: 'PASS' | 'FAIL';
    issues: string;
    stages: VerifyStageResult[];
    skipped: boolean;
    labels: string[];
}

/**
 * Run verification for one round: policy-selected named stages in order, or
 * the default verifier when no issue label has a policy entry, or nothing
 * (PASS) when the matched policy list is empty.
 */
async function runVerification(v: VerificationInput): Promise<VerificationOutcome> {
    const { c, key, worktree, branch, baseSha, round, includeE2e, brief, researchPath } = v;
    const project = c.ctx.project;
    const quote = (list: string[]) => list.map((x) => `\`${x}\``).join(', ');
    const issue = c.issues.get(c.run.project, key);
    const selection = selectPolicyStages(project.policy ?? {}, issue?.labels ?? []);
    const researchSection = researchPath
        ? `## Research\n\nThe builder was given \`${researchPath}\`. Check that the implementation matches the documented API/limits and does not rely on guessed behaviour.\n`
        : '';
    const verifyPath = join(c.dir, 'verify.md');
    const opts: RunTaskOptions = { overrides: v.overrides };

    if (selection.skip) {
        if (existsSync(verifyPath)) unlinkSync(verifyPath);
        writeFileSync(
            verifyPath,
            `# Verify ${key}\n\nVerdict: PASS\n\nSkipped by execution policy (labels: ${selection.matchedLabels.join(', ')}).\n`
        );
        c.save({ verdict: 'PASS', policy_labels: selection.matchedLabels, verify_stages: [], verification: 'skipped' });
        c.event('akoso', 'log', `verification skipped by policy (labels: ${selection.matchedLabels.join(', ')})`);
        return {
            verdict: 'PASS',
            issues: 'See verify.md.',
            stages: [],
            skipped: true,
            labels: selection.matchedLabels,
        };
    }

    if (selection.stages.length) {
        const agentService = newAgentService({ agents: newAgentRepository({ DB: c.ctx.db }) });
        const ref = { name: project.project, path: project.repo };
        const resolved = selection.stages.map((stage) => {
            const agent = agentService.get(ref, stage.name);
            if (!agent) {
                throw pipelineError(
                    `execution policy label "${stage.label}" names unknown agent "${stage.name}" (add .akoso/agents/${stage.name}.md)`
                );
            }
            return { ...stage, agent };
        });
        c.save({ policy_labels: selection.matchedLabels, verification: 'stages' });
        const results: VerifyStageResult[] = [];
        let verdict: 'PASS' | 'FAIL' = 'PASS';
        let issuesText = 'See verify.md.';
        for (const { name, label, agent } of resolved) {
            const file = join(c.dir, policyStageFile(name));
            if (existsSync(file)) unlinkSync(file);
            const prompt = stagePrompt({
                PROJECT: project.project,
                TASK: key,
                STAGE: name,
                LABEL: label,
                WORKTREE: worktree,
                BRANCH: branch,
                BASE: project.base_branch,
                BASE_SHA: baseSha,
                DIFF: join(c.dir, 'diff.patch'),
                BRIEF: brief,
                VERIFY: file,
                CHECKS: quote(checkCommands(project, includeE2e)) || '(none)',
                ROUND: round,
                RESEARCH_SECTION: researchSection,
            });
            const checked = await namedSession(c, agent, name, prompt, worktree, opts, {
                AKOSO_STAGE: name,
                AKOSO_POLICY_LABEL: label,
                AKOSO_VERIFY_FILE: file,
                AKOSO_VERIFY: file,
            });
            if (!checked.ok) {
                const detail = checked.error?.message ?? `exit ${checked.exitCode}`;
                c.event(name, 'warn', `review stage ${name} failed: ${detail}`);
                if (!existsSync(file)) {
                    throw pipelineError(`review stage ${name} failed: ${detail}`, checked.error?.kind);
                }
            }
            if (c.overBudget()) throw pipelineError(`run budget exceeded ($${c.run.costUsd.toFixed(2)})`);
            const parsed = parseVerify(file);
            const result: VerifyStageResult = {
                name,
                label,
                file,
                verdict: parsed.verdict,
                ...(parsed.verdict === 'FAIL' ? { issues: c.maskText(parsed.issues) } : {}),
            };
            results.push(result);
            c.event(name, parsed.verdict === 'PASS' ? 'log' : 'warn', `stage ${name} verdict ${parsed.verdict}`);
            c.save({ verify_stages: results });
            if (parsed.verdict === 'FAIL') {
                verdict = 'FAIL';
                issuesText = c.maskText(`Review stage "${name}" (label "${label}") failed:\n\n${parsed.issues}`);
                break;
            }
        }
        if (verdict === 'PASS') {
            issuesText =
                results.length === 1 && results[0]?.name === 'verifier'
                    ? 'See verify.md.'
                    : `All review stages passed: ${results.map((r) => r.name).join(', ')}.`;
        }
        c.save({ verdict, verify_stages: results });
        return { verdict, issues: issuesText, stages: results, skipped: false, labels: selection.matchedLabels };
    }

    // No policy label matched: the existing verifier flow.
    c.save({ policy_labels: [], verification: 'default' });
    if (existsSync(verifyPath)) unlinkSync(verifyPath);
    const checked = await session(
        c,
        'verifier',
        verifierPrompt({
            PROJECT: project.project,
            TASK: key,
            WORKTREE: worktree,
            BRANCH: branch,
            BASE: project.base_branch,
            BASE_SHA: baseSha,
            DIFF: join(c.dir, 'diff.patch'),
            BRIEF: brief,
            VERIFY: verifyPath,
            CHECKS: quote(checkCommands(project, includeE2e)) || '(none)',
            ROUND: round,
            RESEARCH_SECTION: researchSection,
        }),
        worktree,
        opts,
        { AKOSO_VERIFY: verifyPath }
    );
    if (!checked.ok) {
        c.event('verifier', 'warn', `verifier failed: ${checked.error?.message ?? `exit ${checked.exitCode}`}`);
        if (!existsSync(verifyPath)) {
            throw pipelineError(
                `verifier failed: ${checked.error?.message ?? `exit ${checked.exitCode}`}`,
                checked.error?.kind
            );
        }
    }
    if (c.overBudget()) throw pipelineError(`run budget exceeded ($${c.run.costUsd.toFixed(2)})`);
    const parsed = parseVerify(verifyPath);
    c.save({ verdict: parsed.verdict });
    c.event('akoso', parsed.verdict === 'PASS' ? 'log' : 'warn', `verdict ${parsed.verdict}`);
    return {
        verdict: parsed.verdict,
        issues: c.maskText(parsed.issues),
        stages: [
            {
                name: 'verifier',
                label: '',
                file: verifyPath,
                verdict: parsed.verdict,
                issues: c.maskText(parsed.issues),
            },
        ],
        skipped: false,
        labels: [],
    };
}

/** Run one task through the pipeline. Resolves with the final run (it never throws for a failed build). */
export async function runTask(ctx: PipelineContext, key: string, opts: RunTaskOptions = {}): Promise<Run> {
    const { db, project } = ctx;
    const issues = newIssueServiceFromDb({ DB: db, bus: ctx.bus });
    const issue = issues.require(project.project, key);
    if (issue.status === 'done' || issue.status === 'cancelled') throw pipelineError(`${key} is ${issue.status}`);
    const repo = project.repo;
    const { clean, status } = isClean(repo);
    if (!clean) {
        throw pipelineError(
            `${repo} has uncommitted changes:\n${status}\nCommit or stash them first (merges need a clean base).`
        );
    }
    const previous = latestRun(db, project.project, key);
    const branch = (opts.resume && previous?.branch) || branchFor(key);
    const worktree = (opts.resume && previous?.worktree) || worktreeFor(project, key);
    const previousPid = Number(previous?.data.pid);
    if (
        previous &&
        ACTIVE_STATES.includes(previous.state as RunState) &&
        pidAlive(previousPid) &&
        previousPid !== process.pid
    ) {
        throw pipelineError(`${key} is already running (pid ${previous.data.pid}).`);
    }
    const exists = worktreeExists(repo, worktree) || branchExists(repo, branch);
    if (opts.resume) {
        if (!exists) throw pipelineError(`${key} has no worktree or branch to resume. Run it first: akoso run ${key}`);
        if (previous?.state === 'passed')
            throw pipelineError(`${key} passed already; merge it instead: akoso merge ${key}`);
    } else if (exists && !opts.fresh) {
        const state = previous?.state ?? 'unknown';
        throw pipelineError(
            state === 'passed'
                ? `${key} already passed and is waiting to merge.\n  Merge it:   akoso merge ${key}\n  Discard it: akoso clean ${key}`
                : `${key} already has a worktree or branch (${state}).\n  Resume it:  akoso run ${key} --resume\n  Remove it:  akoso clean ${key}\n  Start over: akoso run ${key} --fresh`
        );
    }

    const owner = lockOwner(`run:${key}`);
    if (!issues.checkout(project.project, key, owner, undefined, ctx.actor)) {
        throw pipelineError(`${key} is checked out by ${issues.require(project.project, key).lockedBy}`);
    }

    const runs = newRunRepository({ DB: db });
    // A resume continues the same run (its events, counters and findings);
    // anything else starts a new one.
    const reuse = opts.resume && previous && previous.state !== 'merged' && previous.artifactDir ? previous : undefined;
    const answerQuestion =
        reuse && typeof reuse.data.question === 'string' && reuse.data.question.trim()
            ? reuse.data.question.trim()
            : '';
    const answerRole =
        reuse && typeof reuse.data.question_role === 'string' && reuse.data.question_role.trim()
            ? (reuse.data.question_role.trim() as AgentRole)
            : 'builder';
    const answerSession = opts.answer ? sessionIdFor(reuse, answerRole) : undefined;
    let runId: number;
    if (reuse) {
        runId = reuse.id;
        db.run('UPDATE runs SET finished_at = NULL WHERE id = ?', [runId]);
        runs.update(runId, {
            data: {
                pid: process.pid,
                resumed: true,
                resume_count: Number(reuse.data.resume_count ?? 0) + 1,
                error: null,
                error_kind: null,
                round: opts.continueRound ? Number(reuse.data.round ?? 0) : 0,
                issues: opts.continueRound ? reuse.data.issues : null,
                stalled: null,
                stalled_at: null,
                gave_up: null,
                gave_up_reason: null,
                gave_up_at: null,
                ...(opts.answer
                    ? {
                          question: null,
                          question_at: null,
                          question_comment_id: null,
                          question_role: null,
                          answer: null,
                          answer_comment_id: null,
                          answer_at: null,
                      }
                    : {}),
            },
        });
    } else {
        const created = runs.create({
            project: project.project,
            task: key,
            issueId: issue.id,
            createdBy: ctx.actor ?? null,
            state: 'queued',
            step: 'queued',
            branch,
            worktree,
            data: {
                title: issue.title,
                pid: process.pid,
                round: 0,
                base_branch: project.base_branch,
                resumed: Boolean(opts.resume),
                resume_count: opts.resume ? Number(previous?.data.resume_count ?? 0) + 1 : 0,
            },
        });
        runId = created.id;
        const artifactDir = join(runsRootOf(ctx), slug(key), String(runId));
        rmSync(artifactDir, { recursive: true, force: true });
        mkdirSync(artifactDir, { recursive: true });
        db.run('UPDATE runs SET artifact_dir = ? WHERE id = ?', [artifactDir, runId]);
    }
    const masker = newSecretMasker(await newSecretServiceFromDb({ DB: db }).resolveValues(project.project));
    const runSpan = ctx.telemetry?.startSpan({
        name: 'akoso.run',
        attributes: {
            'akoso.project': project.project,
            'akoso.task': key,
            'akoso.run.id': runId,
            'akoso.run.kind': 'task',
            'akoso.run.operation': 'run',
            'akoso.resume': Boolean(opts.resume),
        },
    });
    const c = newRunControl(ctx, runs.get(runId) as Run, masker, runSpan);
    void ctx.bus?.emit({ type: 'run.started', project: project.project, task: key, runId });
    c.event('akoso', 'start', `${project.project} · ${key}${opts.resume ? ' (resumed)' : ''}`);

    let finalStatus: IssueStatus | undefined;
    try {
        c.state('briefing', 'worktree');
        if (exists && opts.fresh) removeWorktree(repo, worktree, branch);
        let baseSha: string;
        if (opts.resume) {
            abortMerge(worktree);
            baseSha = mergeBase(repo, project.base_branch, branch);
            if (!baseSha) throw pipelineError('could not find where the branch started');
        } else {
            addWorktree(repo, worktree, branch, project.base_branch);
            baseSha = rev(worktree);
        }
        c.save({ base_sha: baseSha });
        for (const rel of copyEnvFiles(project, worktree)) c.event('akoso', 'log', `copied ${rel}`);

        for (const command of project.commands.setup) {
            c.event('setup', 'log', `$ ${command}`);
            const log = join(c.dir, 'checks', `setup-${slug(command)}.log`);
            const { code, durationS } = await execute(
                project,
                worktree,
                command,
                log,
                project.commands.setup_timeout_min,
                ctx.signal,
                c.maskText
            );
            c.event('setup', code === 0 ? 'log' : 'warn', `exit ${code} (${durationS}s)`);
            if (code !== 0) throw pipelineError(`setup failed: ${command}`);
        }

        const researchPath = await research(c, issue, worktree, opts);
        const brief = writeBrief({
            project,
            issue,
            worktree,
            branch,
            baseSha,
            artifactDir: c.dir,
            researchPath,
            resumeNote: opts.resume ? (opts.answer ? `A person answered: ${opts.answer}` : opts.note) : undefined,
            resumed: opts.resume,
            goals: newGoalServiceFromDb({ DB: db }).goalChain(issue),
        });
        c.event('akoso', 'log', 'brief written');

        const fixRounds = opts.maxFixRounds ?? project.limits.fix_rounds;
        let round = opts.resume && opts.continueRound ? Number(c.data.round ?? 0) : 0;
        let verdict: 'PASS' | 'FAIL' = 'FAIL';
        let issuesText = opts.resume && opts.continueRound ? String(c.data.issues ?? '') : '';
        let checkedSha = rev(worktree);
        let verifierCommitted = false;
        const quote = (list: string[]) => list.map((x) => `\`${x}\``).join(', ');

        while (round <= fixRounds) {
            round++;
            c.state(issuesText ? 'fixing' : 'building', `builder round ${round}`, { round });
            const roundSection =
                round > 1 || issuesText
                    ? `## Fix round ${round}\n\nThe verifier reported the following. Fix these issues, keep the rest working, re-run the checks and commit.\n\n${issuesText}\n`
                    : '';
            const resumeSection =
                opts.resume && round === 1
                    ? `## Resume\n\nThis worktree already contains work from a previous attempt. Do **not** discard it. Run \`git status\` and \`git diff\`, keep the useful edits, finish the task, run the checks, and commit everything that belongs to this task.\n${opts.note ? `\nInstruction: ${opts.note}\n` : ''}`
                    : '';
            const answerRound = Boolean(opts.answer) && round === 1;
            const resumeBuilder = answerRound || round > 1 || (Boolean(opts.resume) && round === 1 && !opts.fresh);
            const built = await session(
                c,
                'builder',
                answerRound
                    ? answerPrompt({
                          ANSWER: opts.answer as string,
                          QUESTION: answerQuestion,
                          TASK: key,
                          WORKTREE: worktree,
                          BRANCH: branch,
                          BRIEF: brief,
                          CHECKS: quote(checkCommands(project, true)) || '(none)',
                      })
                    : builderPrompt({
                          PROJECT: project.project,
                          TASK: key,
                          WORKTREE: worktree,
                          BRANCH: branch,
                          BASE: project.base_branch,
                          BASE_SHA: baseSha,
                          BRIEF: brief,
                          NOTES: join(c.dir, 'notes.md'),
                          TASK_FILE: project.tasks.file || '(none)',
                          ALLOW: quote(project.paths.allow.length ? project.paths.allow : ['the whole worktree']),
                          DENY: quote(
                              project.paths.deny.length ? project.paths.deny : ['nothing beyond the rules above']
                          ),
                          CHECKS: quote(checkCommands(project, true)) || '(none)',
                          RESEARCH_SECTION: researchPath
                              ? `## Research\n\nRead \`${researchPath}\` before choosing a vendor, API or approach. It contains the options, sources and recommendation for this task.\n`
                              : '',
                          RESUME_SECTION: resumeSection,
                          ROUND_SECTION: roundSection,
                      }),
                worktree,
                opts,
                {},
                {
                    resume: resumeBuilder,
                    ...(answerRound
                        ? {
                              fallbackSessionId: answerSession,
                              fallbackUpdatedMs: runUpdatedMs(c.run),
                          }
                        : {}),
                }
            );
            if (!built.ok) {
                throw pipelineError(
                    `builder failed: ${built.error?.message ?? `exit ${built.exitCode}`}`,
                    built.error?.kind
                );
            }
            if (c.overBudget()) throw pipelineError(`run budget exceeded ($${c.run.costUsd.toFixed(2)})`);
            const commits = commitCount(worktree, baseSha);
            if (commits === 0) throw pipelineError('the builder made no commits');
            const stat = diffStat(worktree, baseSha);
            c.save({ commits, files_changed: stat.files, insertions: stat.insertions, deletions: stat.deletions });

            const includeE2e = needsE2e(project, worktree, baseSha);
            const checksOk = await runChecks(c, worktree, includeE2e);
            checkedSha = rev(worktree);
            writeFileSync(join(c.dir, 'diff.patch'), diff(worktree, baseSha));

            if (!checksOk) {
                verdict = 'FAIL';
                issuesText = `The project checks failed:\n\n${failedCheckLogs(c.data.checks as Record<string, CheckResult>)}`;
                c.event('checks', 'warn', 'checks failed; sending back to the builder');
                if (opts.stopAfterChecks) {
                    const out = round > fixRounds;
                    c.state(
                        out ? 'needs-human' : 'fixing',
                        out ? 'checks failed' : `fix round ${round}`,
                        { verdict: 'FAIL', issues: issuesText },
                        out
                    );
                    if (out) c.say(`Checks still fail after ${round} rounds.\n\n${issuesText.slice(0, 3000)}`);
                    return c.run;
                }
            } else {
                if (opts.stopAfterChecks) {
                    c.state('built', 'awaiting verifier', { verdict: null, issues: null });
                    c.event('akoso', 'log', 'checks passed; waiting for a verifier');
                    return c.run;
                }
                c.state('verifying', `verifier round ${round}`);
                const verified = await runVerification({
                    c,
                    key,
                    worktree,
                    branch,
                    baseSha,
                    round,
                    includeE2e,
                    brief,
                    researchPath,
                    overrides: opts.overrides,
                });
                verifierCommitted = commitVerifierChanges(worktree, key);
                verdict = verified.verdict;
                issuesText = verified.issues;
                c.save({ verdict });
                c.event(
                    'akoso',
                    verdict === 'PASS' ? 'log' : 'warn',
                    verified.skipped ? 'verdict PASS (skipped by policy)' : `verdict ${verdict}`
                );
                if (verdict === 'PASS') break;
            }
            if (round > fixRounds) break;
        }

        if (verdict !== 'PASS') {
            c.state('needs-human', 'verification failed', { issues: issuesText }, true);
            c.say(`Verification failed after ${round} round${round === 1 ? '' : 's'}.\n\n${issuesText.slice(0, 3000)}`);
            finalStatus = 'blocked';
            return c.run;
        }

        // Re-run the checks only when the verifier changed the tree.
        if (verifierCommitted || rev(worktree) !== checkedSha) {
            if (!(await runChecks(c, worktree, needsE2e(project, worktree, baseSha)))) {
                c.state('needs-human', 'final checks failed', {}, true);
                c.say(
                    `The checks fail after the verifier's test changes.\n\n${failedCheckLogs(c.data.checks as Record<string, CheckResult>).slice(0, 3000)}`
                );
                finalStatus = 'blocked';
                return c.run;
            }
        } else {
            c.event('akoso', 'log', 'checks not re-run: the tree has not changed since they passed');
        }

        const gate = await tracedIntegrationGate(c, worktree);
        if (!gate.ok) {
            c.state('needs-human', 'integration check failed', { issues: gate.detail }, true);
            c.say(gate.detail.slice(0, 3000));
            finalStatus = 'blocked';
            return c.run;
        }

        c.state('passed', 'ready to merge', { verdict: 'PASS', issues: null }, true);
        c.event('akoso', 'done', 'PASS: branch ready to merge');
        finalStatus = 'in_review';
        if (opts.autoMerge ?? project.limits.auto_merge) {
            issues.release(project.project, key, owner, undefined, ctx.actor);
            const merged = await mergeTask(ctx, key, {
                autoFix: true,
                ...(spanParent(runSpan) ? { parent: spanParent(runSpan) } : {}),
            });
            c.run = merged;
            return merged;
        }
        const decision = ensureMergeApproval(ctx, c.run, key, issues.require(project.project, key));
        c.run = decision;
        return c.run;
    } catch (error) {
        const latest = runs.get(c.run.id);
        if (latest?.state === 'waiting') {
            c.run = latest;
            finalStatus = 'in_review';
            c.event('akoso', 'log', 'waiting for a reply');
            return c.run;
        }
        const aborted = ctx.signal?.aborted;
        const message = error instanceof Error ? error.message : String(error);
        if (aborted) {
            c.state('stopped', 'stopped', {}, true);
            c.event('akoso', 'warn', 'stopped');
            finalStatus = 'todo';
        } else {
            const kind = pipelineErrorKind(error) ?? null;
            c.state('failed', 'error', { error: message.slice(0, 3000), error_kind: kind }, true);
            c.event('akoso', 'warn', message.slice(0, 280));
            c.say(`The run failed: ${message.slice(0, 2000)}`);
            finalStatus = 'blocked';
        }
        return c.run;
    } finally {
        const now = issues.get(project.project, key);
        if (now?.lockedBy === owner) issues.release(project.project, key, owner, finalStatus, ctx.actor);
        if (runSpan) {
            const state = c.run.state;
            const failed = ['failed', 'needs-human', 'stopped'].includes(state);
            runSpan.setAttributes({
                'akoso.run.state': state,
                'akoso.run.outcome': state,
                ...(typeof c.run.data.verdict === 'string' ? { 'akoso.verdict': c.run.data.verdict } : {}),
                ...(c.run.data.round !== undefined ? { 'akoso.round': Number(c.run.data.round) } : {}),
                ...(typeof c.run.data.error_kind === 'string' ? { 'akoso.error.kind': c.run.data.error_kind } : {}),
            });
            runSpan.setStatus(failed ? 'error' : 'ok');
            runSpan.end();
        }
        await ctx.telemetry?.flush();
    }
}

/**
 * Verify a run that has already been built, without rebuilding it (the
 * scheduler calls this when a builder lane stops after its checks pass).
 */
export async function verifyTask(ctx: PipelineContext, key: string, opts: VerifyTaskOptions = {}): Promise<Run> {
    const { db, project } = ctx;
    const runs = newRunRepository({ DB: db });
    const issues = newIssueServiceFromDb({ DB: db, bus: ctx.bus });
    const latest = latestRun(db, project.project, key);
    if (!latest) throw pipelineError(`no run for ${key}`);
    if (latest.state === 'passed') return latest;
    if (latest.state !== 'built') throw pipelineError(`${key} is ${latest.state}, not built`);
    const worktree = latest.worktree || worktreeFor(project, key);
    const branch = latest.branch || branchFor(key);
    if (!worktreeExists(project.repo, worktree)) throw pipelineError(`${key} has no worktree`);
    if (!branchExists(project.repo, branch)) throw pipelineError(`${key} has no branch`);
    abortMerge(worktree);

    const owner = lockOwner(`run:${key}`);
    if (!issues.checkout(project.project, key, owner, undefined, ctx.actor)) {
        throw pipelineError(`${key} is checked out by ${issues.require(project.project, key).lockedBy}`);
    }
    let verifySpan: TelemetrySpanHandle | undefined;
    let control: RunControl | undefined;
    try {
        if (!latest.artifactDir) {
            const dir = join(runsRootOf(ctx), slug(key), String(latest.id));
            mkdirSync(dir, { recursive: true });
            db.run('UPDATE runs SET artifact_dir = ? WHERE id = ?', [dir, latest.id]);
        }
        const masker = newSecretMasker(await newSecretServiceFromDb({ DB: db }).resolveValues(project.project));
        const runRow = runs.get(latest.id) as Run;
        verifySpan = ctx.telemetry?.startSpan({
            name: 'akoso.verify',
            attributes: {
                ...baseSpanAttributes(runRow),
                'akoso.run.operation': 'verify',
                'akoso.round': Number(runRow.data.round ?? 1) || 1,
            },
        });
        const c = newRunControl(ctx, runRow, masker, verifySpan);
        control = c;
        const round = Number(c.data.round ?? 1) || 1;
        const baseSha = String(c.data.base_sha ?? '');
        const fixRounds = project.limits.fix_rounds;
        try {
            c.state('verifying', `verifier round ${round}`, { pid: process.pid });
            c.event('akoso', 'log', `verifier round ${round}`);
            const includeE2e = needsE2e(project, worktree, baseSha);
            writeFileSync(join(c.dir, 'diff.patch'), diff(worktree, baseSha));
            const researchPath = typeof c.data.research === 'string' ? c.data.research : undefined;
            const verified = await runVerification({
                c,
                key,
                worktree,
                branch,
                baseSha,
                round,
                includeE2e,
                brief: join(c.dir, 'brief.md'),
                researchPath,
                overrides: opts.overrides,
            });
            const verifierCommitted = commitVerifierChanges(worktree, key);
            let { verdict, issues: issuesText } = verified;
            if (verdict === 'PASS' && verifierCommitted) {
                if (!(await runChecks(c, worktree, needsE2e(project, worktree, baseSha)))) {
                    verdict = 'FAIL';
                    issuesText = `The verifier's added tests failed:\n\n${failedCheckLogs(c.data.checks as Record<string, CheckResult>)}`;
                }
            }
            if (verdict === 'PASS') {
                const gate = await tracedIntegrationGate(c, worktree);
                if (!gate.ok) {
                    verdict = 'FAIL';
                    issuesText = gate.detail;
                }
            }
            if (verdict === 'PASS') {
                c.state('passed', 'ready to merge', { verdict: 'PASS', issues: null }, true);
                c.event('akoso', 'done', 'PASS: branch ready to merge');
                if (!project.limits.auto_merge) {
                    c.run = ensureMergeApproval(ctx, c.run, key, issues.require(project.project, key));
                }
                return c.run;
            }
            let exhausted = round > fixRounds;
            const integrationConflict = verdict === 'FAIL' && issuesText.includes('conflicts with the current');
            const integrationAttempts = Number(c.data.integration_failures ?? 0);
            const extra: Record<string, unknown> = {};
            if (exhausted && integrationConflict && integrationAttempts < 1) {
                exhausted = false;
                extra.integration_failures = integrationAttempts + 1;
            }
            if (exhausted) {
                c.state('needs-human', 'verification failed', { verdict: 'FAIL', issues: issuesText, ...extra }, true);
                c.event('akoso', 'warn', 'FAIL — needs a human');
                c.say(
                    `Verification failed after ${round} round${round === 1 ? '' : 's'}.\n\n${issuesText.slice(0, 3000)}`
                );
            } else {
                c.state('fixing', `fix round ${round}`, { verdict: 'FAIL', issues: issuesText, ...extra });
                c.event('akoso', 'warn', 'FAIL — sending back to builder');
            }
            return c.run;
        } catch (error) {
            const latest = runs.get(c.run.id);
            if (latest?.state === 'waiting') {
                c.run = latest;
                c.event('akoso', 'log', 'waiting for a reply');
                return c.run;
            }
            const message = error instanceof Error ? error.message : String(error);
            const kind = pipelineErrorKind(error) ?? null;
            c.state('failed', 'verifier error', { error: message.slice(0, 3000), error_kind: kind }, true);
            c.event('akoso', 'warn', message.slice(0, 280));
            c.say(`The verification failed: ${message.slice(0, 2000)}`);
            return c.run;
        }
    } finally {
        const now = issues.get(project.project, key);
        if (now?.lockedBy === owner) issues.release(project.project, key, owner, undefined, ctx.actor);
        if (verifySpan) {
            const state = control?.run.state ?? 'failed';
            const failed = ['failed', 'needs-human', 'stopped'].includes(state);
            verifySpan.setAttributes({
                'akoso.run.state': state,
                'akoso.run.outcome': state,
                ...(typeof control?.run.data.verdict === 'string' ? { 'akoso.verdict': control.run.data.verdict } : {}),
            });
            verifySpan.setStatus(failed ? 'error' : 'ok');
            verifySpan.end();
        }
        await ctx.telemetry?.flush();
    }
}

/**
 * When auto-merge is off (or was skipped for this run), a passed run records
 * one pending merge approval instead of waiting silently. Idempotent per task.
 */
function ensureMergeApproval(ctx: PipelineContext, run: Run, key: string, issue: Issue): Run {
    const approvals = newApprovalRepository({ DB: ctx.db });
    const pending = approvals
        .list({ project: ctx.project.project, kind: 'merge', status: 'pending', subject: `issue:${key}`, limit: 100 })
        .find((approval) => approval.payload.runId === undefined || Number(approval.payload.runId) === run.id);
    if (pending) {
        if (run.data.merge_approval_id !== pending.id) {
            return newRunRepository({ DB: ctx.db }).update(run.id, {
                data: { ...run.data, merge_approval_id: pending.id },
            });
        }
        return run;
    }
    const requesterAgent = issue.assignee?.trim() || 'builder';
    const approval = approvals.create({
        project: ctx.project.project,
        kind: 'merge',
        subject: `issue:${key}`,
        requestedBy: requesterAgent,
        payload: {
            project: ctx.project.project,
            runId: run.id,
            issueId: issue.id,
            issueKey: key,
            task: key,
            agent: requesterAgent,
            requesterAgent,
            title: issue.title,
            branch: run.branch ?? '',
            summary: `Merge ${key}: ${issue.title}`,
        },
    });
    void ctx.bus?.emit({
        type: 'approval.requested',
        id: approval.id,
        project: ctx.project.project,
        kind: 'merge',
        subject: approval.subject,
    });
    newActivityRepository({ DB: ctx.db }).create({
        project: ctx.project.project,
        task: key,
        actor: requesterAgent,
        kind: 'approval.requested',
        message: `merge approval #${approval.id} requested for ${key}`,
        data: { approvalId: approval.id, runId: run.id, issueKey: key },
    });
    return newRunRepository({ DB: ctx.db }).update(run.id, {
        data: { ...run.data, merge_approval_id: approval.id },
    });
}

/** A cross-process lock for merging into a project's base branch. */
function withMergeLock<T>(root: string, key: string, fn: () => Promise<T>): Promise<T> {
    const path = join(root, 'merge.lock');
    mkdirSync(root, { recursive: true });
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            writeFileSync(path, JSON.stringify({ pid: process.pid, task: key, at: nowIso() }), { flag: 'wx' });
            return fn().finally(() => rmSync(path, { force: true }));
        } catch (error) {
            if ((error as { code?: string }).code !== 'EEXIST') throw error;
            const other = readJson<{ pid?: number; task?: string }>(path, {});
            if (other.pid && pidAlive(other.pid))
                throw pipelineError(`another merge is running (${other.task}, pid ${other.pid})`);
            rmSync(path, { force: true });
        }
    }
    throw pipelineError('could not take the merge lock');
}

/** Squash-merge a passed task into the base branch, mark it done at its source, and push if enabled. */
export async function mergeTask(ctx: PipelineContext, key: string, opts: MergeOptions = {}): Promise<Run> {
    const { db, project } = ctx;
    const latest = latestRun(db, project.project, key);
    if (!latest) throw pipelineError(`no run for ${key}`);
    if (latest.state === 'merged') return latest;
    const retry =
        latest.state === 'needs-human' &&
        latest.data.verdict === 'PASS' &&
        String(latest.step ?? '').startsWith('merge');
    if (latest.state !== 'passed' && !retry && !opts.force)
        throw pipelineError(`${key} is ${latest.state}, not passed: nothing to merge`);
    const branch = latest.branch as string;
    if (!branchExists(project.repo, branch)) throw pipelineError(`branch ${branch} does not exist; nothing to merge`);
    const { clean, status } = isClean(project.repo);
    if (!clean) throw pipelineError(`the main checkout is not clean:\n${status}\nCommit or stash first.`);

    const masker = newSecretMasker(await newSecretServiceFromDb({ DB: db }).resolveValues(project.project));
    const mergeSpan = ctx.telemetry?.startSpan({
        name: 'akoso.merge',
        parent: opts.parent,
        attributes: {
            ...baseSpanAttributes(latest),
            'akoso.run.operation': 'merge',
            'akoso.requested_state': latest.state,
        },
    });
    const c = newRunControl(ctx, latest, masker, mergeSpan);
    try {
        return await withMergeLock(runsRootOf(ctx), key, async () => {
            c.state('merging', 'squash merge');
            c.event('akoso', 'log', `merging ${branch}`);
            const issue = c.issues.require(project.project, key);
            try {
                const sha = squashMerge(project.repo, branch, project.base_branch, commitMessage(issue));
                c.issues.setStatus(project.project, key, 'done', ctx.actor);
                // Write back to where the task came from (tick the plan, close the GitHub issue).
                let ticked = false;
                const source =
                    project.tasks.source && project.tasks.source !== 'native'
                        ? ctx.registry.sources.get(project.tasks.source)
                        : undefined;
                if (source) {
                    try {
                        ticked = await writeBackDone(db, c.issues.require(project.project, key), source, {
                            repo: project.repo,
                            options: { ...project.tasks },
                        });
                    } catch (error) {
                        c.event(
                            'akoso',
                            'warn',
                            `could not mark ${key} done at its source: ${String(error).slice(0, 200)}`
                        );
                    }
                }
                if (ticked && project.tasks.file && !isClean(project.repo).clean) {
                    git(project.repo, 'add', '--', project.tasks.file);
                    git(project.repo, 'commit', '-m', `chore: mark ${key} done`);
                }
                let pushed = false;
                if (project.push.enabled) {
                    const result = await pushFastForward(project.repo, {
                        remote: project.push.remote,
                        branch: project.push.branch || project.base_branch,
                        noVerify: project.push.no_verify,
                    });
                    pushed = result.pushed;
                    const pushState = recordPushState(runsRootOf(ctx), result);
                    c.save({ push: pushState });
                    if (!result.ok) c.event('push', 'warn', `push failed: ${String(result.error ?? '').slice(0, 200)}`);
                }
                c.state('merged', 'merged', { error: null, merge: { sha, ticked, pushed, at: nowIso() } }, true);
                c.event('akoso', 'done', `merged as ${sha.slice(0, 8)}`);
                c.say(
                    `Merged into \`${project.base_branch}\` as \`${sha.slice(0, 8)}\`${pushed ? ' and pushed' : ''}.`
                );
                // A direct merge settles any pending merge approval for the task.
                const mergeApprovals = newApprovalRepository({ DB: db });
                for (const approval of mergeApprovals.list({
                    project: project.project,
                    kind: 'merge',
                    status: 'pending',
                    subject: `issue:${key}`,
                    limit: 100,
                })) {
                    mergeApprovals.decide(approval.id, {
                        status: 'approved',
                        decidedBy: ctx.actor ?? null,
                        note: 'merged directly',
                    });
                }
                void ctx.bus?.emit({ type: 'merge.completed', project: project.project, task: key, commit: sha });
                removeWorktree(project.repo, worktreeFor(project, key), branch);
                mergeSpan?.setAttributes({
                    'akoso.merge.state': 'merged',
                    'akoso.merge.commit': sha,
                    'akoso.merge.ticked': ticked,
                    'akoso.merge.pushed': pushed,
                });
                return c.run;
            } catch (error) {
                if (!isAppError(error, 'git/failed')) throw error;
                const conflict = /squash merge failed/.test(error.message);
                const failures = Number(c.data.merge_failures ?? 0) + 1;
                mergeSpan?.setAttributes({
                    'akoso.merge.conflict': conflict,
                    'akoso.merge.failures': failures,
                });
                if (opts.autoFix && conflict && failures <= 1) {
                    const text = `The squash merge into \`${project.base_branch}\` conflicts. In the worktree, run \`git merge ${project.base_branch}\`, resolve every conflict, keep the acceptance criteria and tests green, and commit.\n\n${error.message.slice(-2000)}`;
                    c.state('fixing', 'merge conflict', {
                        verdict: 'FAIL',
                        issues: text,
                        error: error.message.slice(-3000),
                        merge_failures: failures,
                    });
                    c.event('akoso', 'warn', 'merge conflict: sending back to the builder');
                    mergeSpan?.setAttributes({ 'akoso.merge.state': 'conflict' });
                    return c.run;
                }
                c.state(
                    'needs-human',
                    conflict ? 'merge conflict' : 'merge failed',
                    { error: error.message.slice(-3000), merge_failures: failures },
                    true
                );
                c.say(`The merge failed and needs a person.\n\n\`\`\`\n${error.message.slice(-1500)}\n\`\`\``);
                mergeSpan?.setAttributes({ 'akoso.merge.state': conflict ? 'conflict' : 'failed' });
                return c.run;
            }
        });
    } finally {
        if (mergeSpan) {
            const state = c.run.state;
            mergeSpan.setAttributes({ 'akoso.run.state': state, 'akoso.run.outcome': state });
            mergeSpan.setStatus(state === 'merged' ? 'ok' : 'error');
            mergeSpan.end();
        }
        await ctx.telemetry?.flush();
    }
}

/** Remove a task's worktree and branch, and close its last run as stopped. */
export function cleanTask(ctx: PipelineContext, key: string): boolean {
    const { project } = ctx;
    const worktree = worktreeFor(project, key);
    const branch = branchFor(key);
    const had = worktreeExists(project.repo, worktree) || branchExists(project.repo, branch);
    removeWorktree(project.repo, worktree, branch);
    const latest = latestRun(ctx.db, project.project, key);
    if (latest && !['merged', 'stopped'].includes(latest.state)) {
        newRunRepository({ DB: ctx.db }).update(latest.id, { state: 'stopped', step: 'cleaned', finished: true });
    }
    const issues = newIssueServiceFromDb({ DB: ctx.db, bus: ctx.bus });
    const issue = issues.get(project.project, key);
    if (issue && issue.status !== 'done' && issue.status !== 'cancelled') {
        if (issue.lockedBy) issues.release(project.project, key, issue.lockedBy, undefined, ctx.actor);
        issues.setStatus(project.project, key, 'todo', ctx.actor);
    }
    return had;
}
