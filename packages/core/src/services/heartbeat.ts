/**
 * Heartbeat service (T23): decides which named agents are due for a periodic
 * heartbeat or a wake trigger (assigned, commented, approved), claims the wake
 * atomically on the agent row (so triggers do not re-fire and only one wake
 * runs per agent at a time), builds the short wake prompt and executes it in
 * the project's main checkout as a `kind = 'heartbeat'` run with no task.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RunResult } from '@akoso/adapter-sdk';
import { DEFAULT_SESSION_MAX_AGE_MIN, type ResolvedProject } from '@akoso/config';
import { dataDir, logger, nowIso, parseIso, pidAlive, slug } from '@akoso/shared';
import { heartbeatPrompt } from '../pipeline/prompts';
import { newActivityRepository } from '../repositories/activity';
import { newAgentRepository } from '../repositories/agent';
import { newAgentSessionRepository } from '../repositories/agent-session';
import { newApprovalRepository } from '../repositories/approval';
import { newRunRepository } from '../repositories/run';
import type { Agent, AgentWakeState, WakeTrigger } from '../types/agent';
import type { Approval } from '../types/approval';
import type {
    HeartbeatClaim,
    HeartbeatComment,
    HeartbeatContext,
    HeartbeatDue,
    HeartbeatExecuteOptions,
    HeartbeatService,
    HeartbeatServiceInput,
} from '../types/heartbeat';
import { CLOSED_STATUSES, type Issue } from '../types/issue';
import { newAgentService } from './agent';
import { newAgentSessionService } from './agent-session';
import { newIssueServiceFromDb } from './issue';
import { runAgentSession } from './run';
import { newSecretMasker, newSecretServiceFromDb } from './secret';

function collapse(text: string): string {
    return text.split(/\s+/).filter(Boolean).join(' ');
}

function clip(text: string, max: number): string {
    const flat = collapse(text);
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function stateOf(agent: Agent): AgentWakeState {
    return {
        lastHeartbeatAt: agent.lastHeartbeatAt,
        lastWakeAt: agent.lastWakeAt,
        lastCommentId: agent.lastCommentId,
        lastApprovalId: agent.lastApprovalId,
        lastAssignedIds: agent.lastAssignedIds,
    };
}

function sameState(a: AgentWakeState, b: AgentWakeState): boolean {
    return (
        a.lastHeartbeatAt === b.lastHeartbeatAt &&
        a.lastWakeAt === b.lastWakeAt &&
        a.lastCommentId === b.lastCommentId &&
        a.lastApprovalId === b.lastApprovalId &&
        a.lastAssignedIds.length === b.lastAssignedIds.length &&
        a.lastAssignedIds.every((id, index) => id === b.lastAssignedIds[index])
    );
}

function parseArray(value: unknown): unknown[] {
    return Array.isArray(value) ? value : [];
}

function stringField(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

function approvalRequesterAgent(approval: Approval): string {
    const payload = approval.payload;
    return (
        stringField(payload.requesterAgent) ||
        stringField(payload.requestedByAgent) ||
        stringField(payload.requester) ||
        stringField(payload.requestedBy)
    );
}

function approvalTouchesAgent(approval: Approval, agentName: string, issues: Issue[]): boolean {
    const payload = approval.payload;
    if (payload.agent === agentName) return true;
    if (payload.assignee === agentName) return true;
    if (approvalRequesterAgent(approval) === agentName) return true;
    if (approval.requestedBy === agentName) return true;
    if (approval.subject === `agent:${agentName}`) return true;
    const keys = parseArray(payload.issueKeys).filter((value): value is string => typeof value === 'string');
    const ids = parseArray(payload.issueIds)
        .map((value) => Number(value))
        .filter((value) => Number.isInteger(value));
    if (approval.subject.startsWith('issue:')) keys.push(approval.subject.slice('issue:'.length));
    for (const key of keys) {
        if (issues.some((issue) => issue.key === key && issue.assignee === agentName)) return true;
    }
    for (const id of ids) {
        if (issues.some((issue) => issue.id === id && issue.assignee === agentName)) return true;
    }
    return false;
}

function withInstructions(prompt: string, agent: Pick<Agent, 'name' | 'instructions'>): string {
    const text = agent.instructions.trim();
    if (!text) return prompt;
    return `## Agent instructions: ${agent.name}\n\n${text}\n\n---\n\n${prompt}`;
}

function reasonText(agent: Agent, reasons: HeartbeatDue['reasons']): string {
    return reasons
        .map((reason) =>
            reason === 'heartbeat' ? `periodic heartbeat (every ${agent.heartbeatMin} min)` : `wake trigger: ${reason}`
        )
        .join(', ');
}

function buildPrompt(
    project: ResolvedProject,
    agent: Agent,
    reasons: HeartbeatDue['reasons'],
    context: HeartbeatContext,
    blockers: Map<string, string[]>
): string {
    const issueLines = context.openIssues.map((issue) => {
        const openBlockers = blockers.get(issue.key) ?? [];
        const bits = [`- ${issue.key} [${issue.status}] ${issue.title}`];
        if (openBlockers.length) bits.push(`(blocked by ${openBlockers.join(', ')})`);
        if (issue.blockedReason) bits.push(`— blocked: ${clip(issue.blockedReason, 160)}`);
        return bits.join(' ');
    });
    const commentLines = context.comments.map(
        ({ issue, comment }) => `- ${issue.key} · ${comment.author} (${comment.createdAt}): ${clip(comment.body, 400)}`
    );
    const decisionLines = context.decisions.map((approval) => {
        const summary = typeof approval.payload.summary === 'string' ? ` — ${clip(approval.payload.summary, 200)}` : '';
        const note = approval.note ? ` — ${clip(approval.note, 200)}` : '';
        const by = approval.decidedBy ? ` by ${approval.decidedBy}` : '';
        const status = approval.status === 'revision' ? 'revision requested' : approval.status;
        return `- #${approval.id} ${approval.kind} ${approval.subject} → ${status}${by}${note}${summary}`;
    });
    return heartbeatPrompt({
        AGENT: agent.name,
        ROLE: agent.role,
        PROJECT: project.project,
        REPO: project.repo,
        REASONS: reasonText(agent, reasons),
        OPEN_ISSUES: issueLines.join('\n') || '- (none)',
        NEW_COMMENTS: commentLines.join('\n') || '- (none)',
        DECISIONS: decisionLines.join('\n') || '- (none)',
    });
}

export function newHeartbeatService(input: HeartbeatServiceInput): HeartbeatService {
    const db = input.db;
    const agentsRepo = newAgentRepository({ DB: db });
    const agents = newAgentService({ agents: agentsRepo });
    const approvalsRepo = newApprovalRepository({ DB: db });
    const runsRepo = newRunRepository({ DB: db });
    const activity = newActivityRepository({ DB: db });
    const issues = newIssueServiceFromDb({ DB: db, bus: input.bus });

    /** Active heartbeat runs for this agent name across every project; stale dead runs are failed. */
    function hasActive(agentName: string): boolean {
        for (const run of runsRepo.activeHeartbeats(agentName)) {
            const pid = Number(run.data.pid);
            const alive = Number.isFinite(pid) && pid > 0 && pidAlive(pid);
            if (Number.isFinite(pid) && pid > 0 && pid !== process.pid && !alive) {
                runsRepo.update(run.id, {
                    state: 'failed',
                    step: 'interrupted',
                    data: { error: 'interrupted by a restart', error_kind: 'stopped' },
                    finished: true,
                });
                continue;
            }
            return true;
        }
        return false;
    }

    function scan(project: ResolvedProject, agent: Agent, nowMs: number): HeartbeatDue | null {
        const projectIssues = issues.list({ project: project.project });
        const openIssues = projectIssues.filter(
            (issue) => issue.assignee === agent.name && !CLOSED_STATUSES.includes(issue.status)
        );
        const assignedIds = openIssues.map((issue) => issue.id);
        const seenAssigned = new Set(agent.lastAssignedIds);

        const comments: HeartbeatComment[] = [];
        const newComments: HeartbeatComment[] = [];
        let maxCommentId = agent.lastCommentId;
        for (const issue of openIssues) {
            for (const comment of issues.comments(project.project, issue.key)) {
                if (comment.id > maxCommentId) maxCommentId = comment.id;
                if (comment.id > agent.lastCommentId && comment.author !== agent.name && comment.body.trim()) {
                    const entry = { issue, comment };
                    comments.push(entry);
                    newComments.push(entry);
                }
            }
        }
        comments.sort((a, b) => a.comment.id - b.comment.id);
        newComments.sort((a, b) => a.comment.id - b.comment.id);

        const projectApprovals = approvalsRepo.list({ project: project.project, limit: 1000 });
        const decided = projectApprovals.filter(
            (approval) => approval.status !== 'pending' && approval.decidedAt !== null
        );
        const maxApprovalId = decided.reduce((max, approval) => Math.max(max, approval.id), agent.lastApprovalId);
        const decisions = decided
            .filter((approval) => approval.id > agent.lastApprovalId)
            .sort((a, b) => a.id - b.id)
            .slice(-20);

        const triggers = new Set<WakeTrigger>(agent.wakeTriggers);
        const reasons: HeartbeatDue['reasons'] = [];
        const freshAssigned = openIssues.filter((issue) => !seenAssigned.has(issue.id));
        const routineAssigned = freshAssigned.some((issue) => issue.source === 'routine');
        const lastHeartbeat = parseIso(agent.lastHeartbeatAt);
        const periodic =
            agent.heartbeatMin > 0 &&
            (lastHeartbeat === null || nowMs - lastHeartbeat * 1000 >= agent.heartbeatMin * 60_000);
        if (periodic) reasons.push('heartbeat');
        if ((triggers.has('assigned') && freshAssigned.length > 0) || routineAssigned) {
            reasons.push('assigned');
        }
        if (triggers.has('commented') && newComments.length > 0) reasons.push('commented');
        const freshDecisions = decided.filter((approval) => approval.id > agent.lastApprovalId);
        const requestedHere = freshDecisions.some((approval) => approvalRequesterAgent(approval) === agent.name);
        const triggeredApproval =
            triggers.has('approved') &&
            freshDecisions.some((approval) => approvalTouchesAgent(approval, agent.name, projectIssues));
        // A direct requester always hears the decision (including a revise note), even without wake_on.
        if (requestedHere || triggeredApproval) {
            reasons.push('approved');
        }
        if (!reasons.length) return null;

        const blockers = new Map<string, string[]>();
        for (const issue of openIssues) {
            blockers.set(issue.key, issues.openBlockers(project.project, issue.key));
        }
        const context: HeartbeatContext = {
            openIssues,
            comments,
            decisions,
            maxCommentId,
            maxApprovalId,
            assignedIds,
        };
        return {
            project,
            agent,
            reasons,
            context,
            prompt: buildPrompt(project, agent, reasons, context, blockers),
            state: stateOf(agent),
        };
    }

    function due(project: ResolvedProject, nowMs: number): HeartbeatDue[] {
        const ref = { name: project.project, path: project.repo };
        const list = agents.list(ref);
        const out: HeartbeatDue[] = [];
        for (const agent of list) {
            if (agent.paused) continue;
            if (agent.heartbeatMin <= 0 && agent.wakeTriggers.length === 0) {
                // Routines wake their assigned agent once even without wake_on triggers;
                // decisions requested by the agent also wake it to receive the outcome.
                const routineAssigned = issues
                    .list({ project: project.project, assignee: agent.name, source: 'routine' })
                    .some(
                        (issue) => !CLOSED_STATUSES.includes(issue.status) && !agent.lastAssignedIds.includes(issue.id)
                    );
                const directDecision = approvalsRepo
                    .list({ project: project.project, limit: 1000 })
                    .some(
                        (approval) =>
                            approval.status !== 'pending' &&
                            approval.decidedAt !== null &&
                            approval.id > agent.lastApprovalId &&
                            approvalRequesterAgent(approval) === agent.name
                    );
                if (!routineAssigned && !directDecision) continue;
            }
            if (input.overBudget?.(agent, project)) continue;
            if (hasActive(agent.name)) continue;
            const candidate = scan(project, agent, nowMs);
            if (candidate) out.push(candidate);
        }
        return out;
    }

    function claim(candidate: HeartbeatDue, nowMs: number): HeartbeatClaim | null {
        const project = candidate.project;
        const current = agentsRepo.get(project.project, candidate.agent.name);
        if (!current || current.paused) return null;
        if (input.overBudget?.(current, project)) return null;
        if (current.heartbeatMin !== candidate.agent.heartbeatMin) return null;
        if (!sameState(stateOf(current), candidate.state)) return null;
        if (hasActive(current.name)) return null;

        const now = nowIso(new Date(nowMs));
        const next: AgentWakeState = {
            lastHeartbeatAt: now,
            lastWakeAt: now,
            lastCommentId: Math.max(current.lastCommentId, candidate.context.maxCommentId),
            lastApprovalId: Math.max(current.lastApprovalId, candidate.context.maxApprovalId),
            lastAssignedIds: candidate.context.assignedIds,
        };
        if (!agentsRepo.markWoken(project.project, current.name, { expected: candidate.state, next })) return null;

        const run = runsRepo.create({
            project: project.project,
            task: '',
            kind: 'heartbeat',
            agent: current.name,
            state: 'running',
            step: 'heartbeat',
            data: {
                kind: 'heartbeat',
                agent: current.name,
                reasons: candidate.reasons,
                pid: process.pid,
            },
        });
        const root = input.runsRoot ?? join(dataDir(), 'runs', project.project);
        const artifactDir = join(root, 'heartbeats', slug(current.name), String(run.id));
        mkdirSync(artifactDir, { recursive: true });
        const created = runsRepo.update(run.id, { artifactDir });
        activity.create({
            project: project.project,
            task: null,
            actor: current.name,
            kind: 'heartbeat.started',
            message: `${current.name} woke (${candidate.reasons.join(', ')})`,
            data: { runId: created.id, reasons: candidate.reasons },
        });
        return {
            project,
            agent: current,
            run: created,
            reasons: candidate.reasons,
            prompt: candidate.prompt,
        };
    }

    async function execute(claimed: HeartbeatClaim, opts: HeartbeatExecuteOptions = {}) {
        const { project, agent, run, reasons, prompt } = claimed;
        const artifactDir = run.artifactDir as string;
        const fullPrompt = withInstructions(prompt, agent);
        let masker = newSecretMasker({});
        const finish = (state: 'done' | 'failed' | 'stopped', data: Record<string, unknown>): typeof run => {
            const updated = runsRepo.update(run.id, {
                state,
                step: state === 'done' ? 'wake complete' : state === 'stopped' ? 'stopped' : 'wake failed',
                data: masker.data(data) as Record<string, unknown>,
                finished: true,
            });
            void input.bus?.emit({
                type: 'run.state_changed',
                project: updated.project,
                task: updated.task,
                runId: updated.id,
                from: 'running',
                to: state,
            });
            void input.bus?.emit({
                type: 'run.finished',
                project: updated.project,
                task: updated.task,
                runId: updated.id,
                state,
                costUsd: updated.costUsd,
            });
            return updated;
        };
        try {
            const secretValues = await newSecretServiceFromDb({ DB: db }).resolveValues(project.project);
            masker = newSecretMasker(secretValues);
            mkdirSync(artifactDir, { recursive: true });
            writeFileSync(join(artifactDir, 'heartbeat.md'), masker.text(fullPrompt));
            const runner = input.registry.runner(agent.runner);
            const sessions = newAgentSessionService({
                agentSessions: newAgentSessionRepository({ DB: db }),
            });
            const maxAgeRaw = Number(project.limits.session_max_age_min);
            const maxAgeMin = Number.isFinite(maxAgeRaw) ? maxAgeRaw : DEFAULT_SESSION_MAX_AGE_MIN;
            const outcome = await sessions.runWithResume({
                project: project.project,
                agent: agent.name,
                issueKey: '',
                maxAgeMin,
                runner: runner.id,
                model: agent.model || '',
                resume: true,
                canResume: runner.capabilities.resume,
                nowMs: Date.now(),
                signal: opts.signal,
                run: async (resumeSession) => {
                    const result: RunResult = await runAgentSession(db, {
                        run,
                        role: 'heartbeat',
                        agent: agent.name,
                        runner,
                        model: agent.model || undefined,
                        prompt: fullPrompt,
                        cwd: project.repo,
                        skills: agent.skills,
                        projectPath: project.repo,
                        artifactDir,
                        extraDirs: [],
                        timeoutMs: agent.timeoutMin * 60_000,
                        env: { AKOSO_AGENT: agent.name, AKOSO_HEARTBEAT: '1' },
                        mcp: agent.mcp,
                        resumeSession,
                        signal: opts.signal,
                        host: { envScript: project.isolation.env_script || undefined },
                        onEvent: opts.onEvent,
                    });
                    const data = runsRepo.get(run.id)?.data;
                    const roleValue = data?.heartbeat_session;
                    const direct = data?.session_id;
                    const observed =
                        (typeof roleValue === 'string' && roleValue.trim()) ||
                        (typeof direct === 'string' && direct.trim()) ||
                        undefined;
                    return { result, observedSessionId: observed };
                },
            });
            const result = outcome.result;
            if (result.ok) {
                return finish('done', {
                    error: null,
                    error_kind: null,
                    result: (result.finalText ?? '').trim().slice(0, 1000),
                });
            }
            const message = result.error
                ? `${result.error.kind}: ${result.error.message}`
                : `heartbeat exited with code ${result.exitCode}`;
            const state = opts.signal?.aborted ? 'stopped' : 'failed';
            logger.warn(
                {
                    project: project.project,
                    agent: agent.name,
                    runId: run.id,
                    reasons,
                    error: masker.text(message),
                },
                '[Heartbeat] run did not finish cleanly'
            );
            return finish(state, {
                error: message,
                error_kind: result.error?.kind ?? 'other',
            });
        } catch (error) {
            const message = masker.text(error instanceof Error ? error.message : String(error));
            logger.error(
                { project: project.project, agent: agent.name, runId: run.id, reasons, message },
                '[Heartbeat] run failed'
            );
            return finish('failed', { error: message, error_kind: 'other' });
        }
    }

    return { due, claim, execute };
}
