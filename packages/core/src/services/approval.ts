/**
 * Approval services (T22, T26): creates and decides approval rows, records
 * `decided_by` attribution and activity/bus events, and dispatches decisions
 * per kind — plan drafts, new agent files, merge execution and budget
 * overrides. Decisions are visible to heartbeat wake triggers (T23) through
 * the decided approval row and its requester agent.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
    formatAgentFile,
    getProject,
    loadProject,
    type McpConfig,
    parseAgentText,
    validateMcpConfig,
    WAKE_TRIGGERS,
    writeAgentFileContent,
} from '@akoso/config';
import { appError, dataDir, nowIso } from '@akoso/shared';
import type { AgentSyncInput, WakeTrigger } from '../types/agent';
import type {
    Approval,
    ApprovalDecision,
    ApprovalDecisionChoice,
    ApprovalDecisionResult,
    ApprovalDecisionService,
    ApprovalEffect,
    ApprovalService,
    ApprovalServiceInput,
    DecideApprovalInput,
} from '../types/approval';
import type { Issue } from '../types/issue';
import type { Registry } from '../types/registry';
import type { Repository } from '../types/repository';
import type { Telemetry } from '../types/telemetry';
import { newAgentService } from './agent';
import { newConfigHistoryService } from './config-history';
import { newIssueService } from './issue';
import { mergeTask } from './pipeline';

export type { ApprovalServiceInput };

const STATUS_FOR: Record<ApprovalDecisionChoice, ApprovalDecision['status']> = {
    approve: 'approved',
    reject: 'rejected',
    revise: 'revision',
};

const CHOICE_FOR: Record<ApprovalDecision['status'], ApprovalDecisionChoice> = {
    approved: 'approve',
    rejected: 'reject',
    revision: 'revise',
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const cleanString = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

function stringList(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    const out: string[] = [];
    for (const item of value) {
        const text = typeof item === 'string' ? item.trim() : '';
        if (text && !out.includes(text)) out.push(text);
    }
    return out;
}

function wakeList(value: unknown): WakeTrigger[] {
    const out: WakeTrigger[] = [];
    for (const item of stringList(value)) {
        const trigger = item.toLowerCase();
        if ((WAKE_TRIGGERS as readonly string[]).includes(trigger) && !out.includes(trigger as WakeTrigger)) {
            out.push(trigger as WakeTrigger);
        }
    }
    return out;
}

/** Resolve the named agent that requested an approval (for wake + revise notes). */
export function requesterAgentOf(approval: Pick<Approval, 'kind' | 'payload'>): string | null {
    const payload = approval.payload;
    const explicit = cleanString(payload.requesterAgent) || cleanString(payload.requestedByAgent);
    if (explicit) return explicit;
    const requester = cleanString(payload.requester) || cleanString(payload.requestedBy);
    if (requester) return requester;
    if (approval.kind !== 'agent') {
        const agent = cleanString(payload.agent) || cleanString(payload.assignee);
        if (agent) return agent;
    }
    return null;
}

/** Normalize an agent proposal payload or lead-plan agent entry into file fields. */
export function normalizeAgentProposal(payload: Record<string, unknown>): AgentSyncInput {
    const source = isRecord(payload.agent) ? payload.agent : payload;
    const name = cleanString(source.name) || cleanString(payload.name) || cleanString(payload.agentName);
    if (!name) throw appError('approval/invalid', 'an agent approval needs a name');
    const role = cleanString(source.role) || cleanString(payload.role);
    if (!role) throw appError('approval/invalid', `agent ${name} needs a role`);
    const runner = cleanString(source.runner) || cleanString(payload.runner);
    if (!runner) throw appError('approval/invalid', `agent ${name} needs a runner`);
    const model = cleanString(source.model ?? payload.model);
    const skills = stringList(source.skills ?? payload.skills);
    const managerRaw = source.manager ?? payload.manager;
    const manager = typeof managerRaw === 'string' && managerRaw.trim() ? managerRaw.trim() : null;
    const timeoutRaw = source.timeout_min ?? source.timeoutMin ?? payload.timeout_min ?? payload.timeoutMin;
    const timeoutNum = timeoutRaw === undefined || timeoutRaw === null ? 45 : Number(timeoutRaw);
    if (!Number.isFinite(timeoutNum) || timeoutNum <= 0) {
        throw appError('approval/invalid', `agent ${name} timeout_min must be a positive number`);
    }
    const heartbeatRaw =
        source.heartbeat_min ??
        source.heartbeatMin ??
        source.heartbeat ??
        payload.heartbeat_min ??
        payload.heartbeatMin;
    const heartbeatNum = heartbeatRaw === undefined || heartbeatRaw === null ? 0 : Number(heartbeatRaw);
    if (!Number.isInteger(heartbeatNum) || heartbeatNum < 0) {
        throw appError('approval/invalid', `agent ${name} heartbeat must be 0 or a positive whole number of minutes`);
    }
    const wakeTriggers = wakeList(
        source.wake_triggers ??
            source.wake_on ??
            source.wakeTriggers ??
            source.wakeOn ??
            payload.wake_triggers ??
            payload.wake_on ??
            payload.wakeTriggers ??
            payload.wakeOn
    );
    const instructionsRaw = source.instructions ?? payload.instructions;
    const instructions = typeof instructionsRaw === 'string' ? instructionsRaw.trim() : '';
    let mcp: McpConfig | undefined;
    const mcpRaw = source.mcp ?? payload.mcp;
    if (mcpRaw !== undefined) {
        try {
            const parsed = validateMcpConfig(mcpRaw, `agent ${name} mcp`);
            if (Object.keys(parsed).length) mcp = parsed;
        } catch (error) {
            throw appError('approval/invalid', error instanceof Error ? error.message : `agent ${name} mcp is invalid`);
        }
    }
    return {
        name,
        role,
        runner,
        model,
        skills,
        manager,
        timeoutMin: timeoutNum,
        heartbeatMin: heartbeatNum,
        wakeTriggers,
        ...(mcp ? { mcp } : {}),
        instructions,
        source: 'file',
    };
}

function renderAgentFile(input: AgentSyncInput): string {
    const text = formatAgentFile({
        role: input.role,
        runner: input.runner,
        model: input.model,
        skills: input.skills,
        manager: input.manager,
        timeout_min: input.timeoutMin,
        heartbeat_min: input.heartbeatMin,
        wake_triggers: input.wakeTriggers,
        mcp: input.mcp,
        instructions: input.instructions,
    });
    // Validate the exact content before anything touches disk.
    parseAgentText(text, input.name, `.akoso/agents/${input.name}.md`);
    return text;
}

function mergeTaskKey(approval: Approval): string {
    const payload = approval.payload;
    const direct = cleanString(payload.task) || cleanString(payload.issueKey) || cleanString(payload.key);
    if (direct) return direct;
    if (approval.subject.startsWith('issue:')) return approval.subject.slice('issue:'.length);
    return '';
}

function goalIdOf(approval: Approval): number {
    const direct = Number(approval.payload.goalId);
    if (Number.isInteger(direct) && direct > 0) return direct;
    if (approval.subject.startsWith('goal:')) {
        const id = Number(approval.subject.slice('goal:'.length));
        if (Number.isInteger(id) && id > 0) return id;
    }
    throw appError('approval/invalid', `approval ${approval.id} has no goal to apply`);
}

/** Move a plan's draft issues to todo and drop the `draft` label. */
export function movePlanDrafts(
    repo: Repository,
    goalId: number,
    actor?: string | null,
    bus?: import('../types/events').EventBus
): Issue[] {
    const issues = newIssueService(repo, { bus });
    const drafts = issues
        .list({ goalId, label: 'draft', status: 'backlog' })
        .sort((a, b) => (a.project === b.project ? a.id - b.id : a.project.localeCompare(b.project)));
    return drafts.map((issue) =>
        issues.update(
            issue.project,
            issue.key,
            { status: 'todo', labels: issue.labels.filter((label) => label !== 'draft') },
            actor ?? undefined
        )
    );
}

export function newApprovalService(input: ApprovalServiceInput): ApprovalService {
    const repo = input.approvals;

    function create(row: Parameters<ApprovalService['create']>[0]) {
        const made = repo.create(row);
        void input.bus?.emit({
            type: 'approval.requested',
            id: made.id,
            ...(made.project ? { project: made.project } : {}),
            kind: made.kind,
            subject: made.subject,
        });
        return made;
    }

    function decide(id: number, decision: Parameters<ApprovalService['decide']>[1]) {
        const before = repo.require(id);
        if (before.status !== 'pending') {
            throw appError('approval/conflict', `approval ${id} was already ${before.status}`);
        }
        const decided = repo.decide(id, decision);
        void input.bus?.emit({
            type: 'approval.decided',
            id: decided.id,
            status: decided.status,
            ...(decided.project ? { project: decided.project } : {}),
            kind: decided.kind,
            subject: decided.subject,
            ...(decided.decidedBy ? { decidedBy: decided.decidedBy } : {}),
            ...(decided.note ? { note: decided.note } : {}),
        });
        return decided;
    }

    return {
        create,
        get: repo.get,
        require: repo.require,
        list: repo.list,
        decide,
    };
}

export interface ApprovalDecisionServiceInput {
    db: import('@akoso/db').Database;
    repo: Repository;
    registry: Registry;
    bus?: import('../types/events').EventBus;
    /** Per-project runs root; defaults to `<data>/runs/<project>`. */
    runsRoot?: string | ((project: string) => string);
    /** OTLP exporter passed into merge workflows. */
    telemetry?: Telemetry;
    /** Clock for decision timestamps (tests). */
    now?: () => number | Date;
}

function choiceFromInput(input: DecideApprovalInput): ApprovalDecisionChoice {
    if (input.decision) {
        if (!['approve', 'reject', 'revise'].includes(input.decision)) {
            throw appError('approval/invalid', `unknown approval decision: ${String(input.decision)}`);
        }
        return input.decision;
    }
    if (input.status) {
        const choice = CHOICE_FOR[input.status];
        if (choice) return choice;
    }
    throw appError('approval/invalid', 'a decision must be approve, reject or revise');
}

/** Full approval decision service used by the CLI, server and scheduler tests. */
export function newApprovalDecisionService(input: ApprovalDecisionServiceInput): ApprovalDecisionService {
    const db = input.db;
    const repo = input.repo;
    const registry = input.registry;
    const bus = input.bus;
    const activities = repo.activity;

    function runsRootFor(project: string): string {
        if (typeof input.runsRoot === 'function') return input.runsRoot(project);
        if (typeof input.runsRoot === 'string') return input.runsRoot;
        return join(dataDir(), 'runs', project);
    }

    function validateEffect(approval: Approval, choice: ApprovalDecisionChoice): void {
        if (approval.kind === 'agent' && choice === 'approve') {
            if (!approval.project) throw appError('approval/invalid', 'an agent approval needs a project');
            const row = getProject(db, approval.project);
            if (!row) throw appError('approval/invalid', `unknown project: ${approval.project}`);
            const proposal = normalizeAgentProposal(approval.payload);
            renderAgentFile(proposal);
            const path = join(row.path, '.akoso', 'agents', `${proposal.name}.md`);
            if (existsSync(path)) {
                throw appError('approval/conflict', `agent file already exists: .akoso/agents/${proposal.name}.md`);
            }
        }
        if (approval.kind === 'merge' && choice === 'approve') {
            const projectName = approval.project ?? cleanString(approval.payload.project);
            if (!projectName) throw appError('approval/invalid', 'a merge approval needs a project');
            if (!getProject(db, projectName)) throw appError('approval/invalid', `unknown project: ${projectName}`);
        }
        if (approval.kind === 'plan' && choice === 'approve') goalIdOf(approval);
    }

    function applyPlan(approval: Approval, choice: ApprovalDecisionChoice, decidedBy: string | null): ApprovalEffect {
        const goalId = goalIdOf(approval);
        if (choice === 'approve') {
            const updated = movePlanDrafts(repo, goalId, decidedBy, bus);
            const goal = repo.goals.get(goalId);
            const projects = new Set<string>();
            if (approval.project) projects.add(approval.project);
            const payloadProject = cleanString(approval.payload.project);
            if (payloadProject) projects.add(payloadProject);
            for (const issue of updated) projects.add(issue.project);
            const message = `approved plan for goal ${goalId}${goal ? `: ${goal.title}` : ''} (${updated.length} issue${
                updated.length === 1 ? '' : 's'
            } to todo)`;
            const data = { goalId, approvalIds: [approval.id], issueKeys: updated.map((i) => i.key) };
            if (!projects.size) {
                activities.create({
                    project: null,
                    task: null,
                    actor: decidedBy,
                    kind: 'goal.approved',
                    message,
                    data,
                });
            } else {
                for (const project of projects) {
                    activities.create({ project, task: null, actor: decidedBy, kind: 'goal.approved', message, data });
                }
            }
            return {
                kind: 'plan',
                decision: choice,
                project: approval.project,
                issues: updated,
                wakeAgent: requesterAgentOf(approval),
            };
        }
        // Reject and revise keep the drafts in backlog with the draft label.
        return {
            kind: 'plan',
            decision: choice,
            project: approval.project,
            issues: [],
            wakeAgent: requesterAgentOf(approval),
        };
    }

    function applyAgent(approval: Approval, choice: ApprovalDecisionChoice, decidedBy: string | null): ApprovalEffect {
        if (choice !== 'approve') {
            return {
                kind: 'agent',
                decision: choice,
                project: approval.project,
                wakeAgent: requesterAgentOf(approval),
            };
        }
        const projectName = approval.project as string;
        const row = getProject(db, projectName);
        if (!row) throw appError('approval/invalid', `unknown project: ${projectName}`);
        const proposal = normalizeAgentProposal(approval.payload);
        const relativeFile = `.akoso/agents/${proposal.name}.md`;
        const user = decidedBy ? repo.access?.getUser(decidedBy) : null;
        const who = decidedBy ? user?.name?.trim() || user?.email || decidedBy : 'system';
        const history = newConfigHistoryService({ db, history: repo.configHistory, agents: repo.agents });
        writeAgentFileContent(row.path, relativeFile, renderAgentFile(proposal), {
            history,
            actor: who,
            project: projectName,
            action: `create agent ${proposal.name}`,
            message: `created via approval #${approval.id}`,
        });
        const agents = newAgentService({ agents: repo.agents });
        const synced = agents.sync({ name: projectName, path: row.path });
        const created =
            synced.find((agent) => agent.name === proposal.name) ??
            agents.get({ name: projectName, path: row.path }, proposal.name);
        activities.create({
            project: projectName,
            task: null,
            actor: decidedBy,
            kind: 'agent.created',
            message: `created agent ${proposal.name} (${proposal.role}) in ${projectName}`,
            data: { approvalId: approval.id, agent: proposal.name, role: proposal.role, file: relativeFile },
        });
        return {
            kind: 'agent',
            decision: choice,
            project: projectName,
            ...(created ? { agent: created } : {}),
            file: relativeFile,
            wakeAgent: requesterAgentOf(approval),
        };
    }

    async function applyMerge(
        approval: Approval,
        choice: ApprovalDecisionChoice,
        decidedBy: string | null
    ): Promise<ApprovalEffect> {
        const projectName = approval.project ?? cleanString(approval.payload.project);
        if (!projectName) throw appError('approval/invalid', 'a merge approval needs a project');
        const row = getProject(db, projectName);
        if (!row) throw appError('approval/invalid', `unknown project: ${projectName}`);
        const project = loadProject(row.path);
        const issues = newIssueService(repo, { bus });
        let key = mergeTaskKey(approval);
        if (!key && approval.payload.runId !== undefined) {
            const run = repo.run.get(Number(approval.payload.runId));
            if (run) key = run.task;
        }
        if (!key && approval.subject.startsWith('run:')) {
            const run = repo.run.get(Number(approval.subject.slice('run:'.length)));
            if (run) key = run.task;
        }
        if (!key) throw appError('approval/invalid', `approval ${approval.id} has no task to merge`);
        if (choice === 'approve') {
            const run = await mergeTask(
                {
                    db,
                    registry,
                    project,
                    bus,
                    runsRoot: runsRootFor(projectName),
                    actor: decidedBy ?? undefined,
                    ...(input.telemetry ? { telemetry: input.telemetry } : {}),
                },
                key,
                { autoFix: true }
            );
            return {
                kind: 'merge',
                decision: choice,
                project: projectName,
                run,
                wakeAgent: requesterAgentOf(approval),
            };
        }
        const run = repo.run.list({ project: projectName, task: key, limit: 1 })[0];
        const note = approval.note?.trim();
        const reason = note || (choice === 'reject' ? 'merge approval rejected' : 'merge approval revise requested');
        const label = choice === 'reject' ? 'rejected' : 'sent back for revision';
        if (run) {
            repo.run.update(run.id, {
                state: 'needs-human',
                step: choice === 'reject' ? 'approval: merge rejected' : 'approval: merge revise requested',
                data: {
                    ...run.data,
                    error: reason,
                    approval_decision: { id: approval.id, decision: choice, note: note ?? null, by: decidedBy },
                },
                finished: true,
            });
        }
        const issue = issues.get(projectName, key);
        if (issue && issue.status !== 'done' && issue.status !== 'cancelled') {
            issues.update(
                projectName,
                key,
                {
                    status: 'blocked',
                    blockedReason: `Merge approval ${label}${note ? `: ${note}` : ''}`,
                    blockedAt: nowIso(),
                },
                decidedBy ?? undefined
            );
            issues.comment(projectName, key, {
                author: 'akoso',
                authorKind: 'system',
                body: `Merge approval #${approval.id} was ${label}${decidedBy ? ` by ${decidedBy}` : ''}${note ? `: ${note}` : '.'}`,
            });
        }
        const updatedRun = run ? repo.run.get(run.id) : undefined;
        return {
            kind: 'merge',
            decision: choice,
            project: projectName,
            ...(updatedRun ? { run: updatedRun } : {}),
            wakeAgent: requesterAgentOf(approval),
        };
    }

    function applyBudget(approval: Approval, choice: ApprovalDecisionChoice): ApprovalEffect {
        // The budget service reads approved approval rows for the period; no other write is needed.
        const payloadProject = cleanString(approval.payload.project);
        return {
            kind: 'budget',
            decision: choice,
            project: approval.project ?? (payloadProject || null),
            wakeAgent: requesterAgentOf(approval),
        };
    }

    function activityMessage(approval: Approval, choice: ApprovalDecisionChoice, decidedBy: string | null): string {
        const verb = choice === 'approve' ? 'approved' : choice === 'reject' ? 'rejected' : 'requested revision of';
        const note = approval.note ? `: ${approval.note}` : '';
        return `${decidedBy ?? 'someone'} ${verb} ${approval.kind} approval #${approval.id} (${approval.subject})${note}`;
    }

    async function decide(id: number, raw: DecideApprovalInput): Promise<ApprovalDecisionResult> {
        const approval = repo.approvals.require(id);
        if (approval.status !== 'pending') {
            throw appError('approval/conflict', `approval ${id} was already ${approval.status}`);
        }
        const choice = choiceFromInput(raw);
        const noteGiven = raw.note !== undefined;
        const note = typeof raw.note === 'string' ? raw.note.trim() : '';
        if (choice === 'revise' && !note) {
            throw appError('approval/invalid', 'a revise decision needs a note for the requester');
        }
        const decidedBy = raw.decidedBy?.trim() || null;
        validateEffect(approval, choice);

        const status = STATUS_FOR[choice];
        repo.approvals.decide(id, {
            status,
            decidedBy,
            ...(noteGiven ? { note: note || null } : {}),
        });
        const decided = repo.approvals.require(id);
        void bus?.emit({
            type: 'approval.decided',
            id: decided.id,
            status: decided.status,
            ...(decided.project ? { project: decided.project } : {}),
            kind: decided.kind,
            subject: decided.subject,
            ...(decided.decidedBy ? { decidedBy: decided.decidedBy } : {}),
            ...(decided.note ? { note: decided.note } : {}),
        });

        let effect: ApprovalEffect;
        if (approval.kind === 'plan') effect = applyPlan(decided, choice, decidedBy);
        else if (approval.kind === 'agent') effect = applyAgent(decided, choice, decidedBy);
        else if (approval.kind === 'merge') effect = await applyMerge(decided, choice, decidedBy);
        else effect = applyBudget(decided, choice);

        const requester = requesterAgentOf(decided);
        if (!effect.wakeAgent && requester) effect.wakeAgent = requester;

        const project =
            decided.project ?? (typeof decided.payload.project === 'string' ? decided.payload.project : null);
        activities.create({
            project,
            task: approval.kind === 'merge' ? mergeTaskKey(decided) || null : null,
            actor: decidedBy,
            kind: 'approval.decided',
            message: activityMessage(decided, choice, decidedBy),
            data: {
                approvalId: decided.id,
                kind: decided.kind,
                subject: decided.subject,
                decision: choice,
                status: decided.status,
                note: decided.note,
                requesterAgent: requester,
            },
        });

        return { approval: decided, decision: choice, effects: effect };
    }

    return { decide };
}

/** Build a decision service directly from a database handle (CLI, server, tests). */
export function newApprovalDecisionServiceFromDb(options: {
    DB: import('@akoso/db').Database;
    repo: Repository;
    registry: Registry;
    bus?: import('../types/events').EventBus;
    runsRoot?: string | ((project: string) => string);
    telemetry?: Telemetry;
}): ApprovalDecisionService {
    return newApprovalDecisionService({
        db: options.DB,
        repo: options.repo,
        registry: options.registry,
        bus: options.bus,
        runsRoot: options.runsRoot,
        telemetry: options.telemetry,
    });
}
