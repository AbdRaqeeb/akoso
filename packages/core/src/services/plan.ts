/**
 * Lead planning and plan approval (T22): runs the `lead` agent read-only in
 * the project's main checkout, turns its JSON plan into backlog issues with
 * the `draft` label linked to the goal, adds blockers and suggested
 * assignees, and records a pending `plan` approval. Approving moves those
 * drafts to `todo` and removes the `draft` label.
 */

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { RunnerAdapter } from '@akoso/adapter-sdk';
import { getProject, loadProject, WAKE_TRIGGERS, type WakeTrigger } from '@akoso/config';
import type { Database } from '@akoso/db';
import { appError, dataDir, isAppError } from '@akoso/shared';
import { leadPrompt } from '../pipeline/prompts';
import type { Agent } from '../types/agent';
import type { Approval } from '../types/approval';
import type { EventBus } from '../types/events';
import type { Issue } from '../types/issue';
import type { LeadPlan, PlanService, PlanTask, ProposedAgent } from '../types/plan';
import type { Registry } from '../types/registry';
import type { Repository } from '../types/repository';
import { newAgentService } from './agent';
import { newApprovalService } from './approval';
import { newGoalService } from './goal';
import { newIssueService } from './issue';
import { runAgentSession } from './run';

export interface PlanServiceInput {
    db: Database;
    repo: Repository;
    registry: Registry;
    bus?: EventBus;
    /** Root for plan run artifacts; defaults to `<data>/runs`. */
    runsRoot?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringList(value: unknown, where: string): string[] {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) throw appError('plan/invalid', `${where} must be a list of strings`);
    const out: string[] = [];
    for (const item of value) {
        if (typeof item !== 'string') throw appError('plan/invalid', `${where} must be a list of strings`);
        const text = item.trim();
        if (text && !out.includes(text)) out.push(text);
    }
    return out;
}

function parseTask(value: unknown, index: number): PlanTask {
    const where = `plan task ${index + 1}`;
    if (!isRecord(value)) throw appError('plan/invalid', `${where} must be an object`);
    if (typeof value.title !== 'string' || !value.title.trim()) {
        throw appError('plan/invalid', `${where} needs a title`);
    }
    const title = value.title.trim();
    if (value.body !== undefined && value.body !== null && typeof value.body !== 'string') {
        throw appError('plan/invalid', `${where} (${title}) body must be a string`);
    }
    const body = typeof value.body === 'string' ? value.body : '';
    const acceptance = stringList(value.acceptance, `${where} (${title}) acceptance`);
    const labels = stringList(value.labels, `${where} (${title}) labels`).filter((label) => label !== 'draft');
    if (value.assignee !== undefined && value.assignee !== null && typeof value.assignee !== 'string') {
        throw appError('plan/invalid', `${where} (${title}) assignee must be a string or null`);
    }
    const assignee = typeof value.assignee === 'string' && value.assignee.trim() ? value.assignee.trim() : null;
    let priority = 2;
    if (value.priority !== undefined && value.priority !== null) {
        if (
            typeof value.priority !== 'number' ||
            !Number.isInteger(value.priority) ||
            value.priority < 0 ||
            value.priority > 4
        ) {
            throw appError('plan/invalid', `${where} (${title}) priority must be an integer 0 to 4`);
        }
        priority = value.priority;
    }
    const blockedBy = stringList(value.blockedBy, `${where} (${title}) blockedBy`);
    return { title, body, acceptance, labels, assignee, priority, blockedBy };
}

function parseProposedAgent(value: unknown, index: number): ProposedAgent {
    const where = `plan agent ${index + 1}`;
    if (!isRecord(value)) throw appError('plan/invalid', `${where} must be an object`);
    const name = typeof value.name === 'string' ? value.name.trim() : '';
    if (!name) throw appError('plan/invalid', `${where} needs a name`);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
        throw appError('plan/invalid', `${where} name must use letters, digits, . _ -`);
    }
    const role = typeof value.role === 'string' ? value.role.trim() : '';
    if (!role) throw appError('plan/invalid', `${where} (${name}) needs a role`);
    const runner = typeof value.runner === 'string' ? value.runner.trim() : '';
    if (!runner) throw appError('plan/invalid', `${where} (${name}) needs a runner`);
    if (value.model !== undefined && value.model !== null && typeof value.model !== 'string') {
        throw appError('plan/invalid', `${where} (${name}) model must be a string`);
    }
    const model = typeof value.model === 'string' ? value.model.trim() : '';
    const skills = stringList(value.skills, `${where} (${name}) skills`);
    if (value.manager !== undefined && value.manager !== null && typeof value.manager !== 'string') {
        throw appError('plan/invalid', `${where} (${name}) manager must be a string or null`);
    }
    const manager = typeof value.manager === 'string' && value.manager.trim() ? value.manager.trim() : null;
    let timeoutMin = 45;
    if (value.timeout_min !== undefined && value.timeout_min !== null) {
        if (typeof value.timeout_min !== 'number' || !Number.isFinite(value.timeout_min) || value.timeout_min <= 0) {
            throw appError('plan/invalid', `${where} (${name}) timeout_min must be a positive number`);
        }
        timeoutMin = value.timeout_min;
    }
    let heartbeatMin = 0;
    if (value.heartbeat_min !== undefined && value.heartbeat_min !== null) {
        if (
            typeof value.heartbeat_min !== 'number' ||
            !Number.isInteger(value.heartbeat_min) ||
            value.heartbeat_min < 0
        ) {
            throw appError('plan/invalid', `${where} (${name}) heartbeat_min must be 0 or a positive whole number`);
        }
        heartbeatMin = value.heartbeat_min;
    }
    const wakeTriggers: WakeTrigger[] = [];
    if (value.wake_on !== undefined && value.wake_on !== null) {
        for (const raw of stringList(value.wake_on, `${where} (${name}) wake_on`)) {
            const trigger = raw.toLowerCase();
            if (!(WAKE_TRIGGERS as readonly string[]).includes(trigger)) {
                throw appError(
                    'plan/invalid',
                    `${where} (${name}) wake_on entries must be one of ${WAKE_TRIGGERS.join(', ')}`
                );
            }
            if (!wakeTriggers.includes(trigger as WakeTrigger)) wakeTriggers.push(trigger as WakeTrigger);
        }
    }
    if (value.instructions !== undefined && value.instructions !== null && typeof value.instructions !== 'string') {
        throw appError('plan/invalid', `${where} (${name}) instructions must be a string`);
    }
    const instructions = typeof value.instructions === 'string' ? value.instructions.trim() : '';
    return {
        name,
        role,
        runner,
        model,
        skills,
        manager,
        timeout_min: timeoutMin,
        heartbeat_min: heartbeatMin,
        wake_triggers: wakeTriggers,
        instructions,
    };
}

/** Validate the plan shape (title, body, acceptance, labels, assignee, priority, blockedBy). */
export function validatePlan(value: unknown): LeadPlan {
    if (!isRecord(value)) throw appError('plan/invalid', 'the lead plan must be a JSON object');
    const summary = typeof value.summary === 'string' ? value.summary.trim() : '';
    if (!Array.isArray(value.tasks) || value.tasks.length === 0) {
        throw appError('plan/invalid', 'the lead plan needs a non-empty "tasks" list');
    }
    const tasks = value.tasks.map((task, index) => parseTask(task, index));
    const seen = new Set<string>();
    for (const task of tasks) {
        const key = task.title.toLowerCase();
        if (seen.has(key)) throw appError('plan/invalid', `the lead plan has duplicate task title "${task.title}"`);
        seen.add(key);
    }
    let agents: ProposedAgent[] | undefined;
    if (value.agents !== undefined && value.agents !== null) {
        if (!Array.isArray(value.agents)) throw appError('plan/invalid', 'the lead plan "agents" must be a list');
        const parsedAgents = value.agents.map((agent, index) => parseProposedAgent(agent, index));
        const names = new Set<string>();
        for (const agent of parsedAgents) {
            const key = agent.name.toLowerCase();
            if (names.has(key))
                throw appError('plan/invalid', `the lead plan has duplicate agent name "${agent.name}"`);
            names.add(key);
        }
        if (parsedAgents.length) agents = parsedAgents;
    }
    return { summary, tasks, ...(agents ? { agents } : {}) };
}

function parseJson(text: string): unknown {
    const tryParse = (raw: string): unknown | undefined => {
        try {
            return JSON.parse(raw) as unknown;
        } catch {
            return undefined;
        }
    };
    const trimmed = text.trim();
    const direct = tryParse(trimmed);
    if (direct !== undefined) return direct;
    for (const match of trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
        const block = match[1]?.trim();
        if (!block) continue;
        const parsed = tryParse(block);
        if (parsed !== undefined) return parsed;
    }
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
        const parsed = tryParse(trimmed.slice(start, end + 1));
        if (parsed !== undefined) return parsed;
    }
    throw appError('plan/invalid', "the lead's reply did not contain a valid JSON plan");
}

/** Extract and validate a plan from the lead's reply (raw JSON or a fenced code block). */
export function parseLeadPlan(text: string): LeadPlan {
    if (!text.trim()) throw appError('plan/invalid', 'the lead returned an empty reply');
    try {
        return validatePlan(parseJson(text));
    } catch (error) {
        if (isAppError(error, 'plan/invalid')) throw error;
        throw appError(
            'plan/invalid',
            `could not read the lead plan: ${error instanceof Error ? error.message : String(error)}`
        );
    }
}

type ResolvedRef = { kind: 'plan'; index: number } | { kind: 'existing'; key: string };

function resolveRefs(plan: LeadPlan, existingKeys: Map<string, string>): ResolvedRef[][] {
    const byTitle = new Map(plan.tasks.map((task, index) => [task.title.trim().toLowerCase(), index]));
    const resolved: ResolvedRef[][] = [];
    for (let i = 0; i < plan.tasks.length; i++) {
        const task = plan.tasks[i] as PlanTask;
        const refs: ResolvedRef[] = [];
        for (const raw of task.blockedBy) {
            const ref = raw.trim();
            const numeric = /^#(\d+)$/.exec(ref);
            if (numeric) {
                const index = Number(numeric[1]) - 1;
                if (!Number.isInteger(index) || index < 0 || index >= plan.tasks.length) {
                    throw appError(
                        'plan/invalid',
                        `task "${task.title}" is blocked by ${ref}, but the plan has ${plan.tasks.length} tasks`
                    );
                }
                if (index === i) throw appError('plan/invalid', `task "${task.title}" cannot be blocked by itself`);
                refs.push({ kind: 'plan', index });
                continue;
            }
            const byName = byTitle.get(ref.toLowerCase());
            if (byName !== undefined) {
                if (byName === i) throw appError('plan/invalid', `task "${task.title}" cannot be blocked by itself`);
                refs.push({ kind: 'plan', index: byName });
                continue;
            }
            const existing = existingKeys.get(ref.toLowerCase());
            if (existing) {
                refs.push({ kind: 'existing', key: existing });
                continue;
            }
            throw appError('plan/invalid', `task "${task.title}" is blocked by unknown reference "${ref}"`);
        }
        resolved.push(refs);
    }
    // Reject cycles among plan tasks before creating anything.
    const state = new Map<number, 'visiting' | 'done'>();
    const visit = (index: number) => {
        if (state.get(index) === 'done') return;
        if (state.get(index) === 'visiting') {
            throw appError('plan/invalid', `blockedBy makes a cycle involving "${plan.tasks[index]?.title ?? index}"`);
        }
        state.set(index, 'visiting');
        for (const ref of resolved[index] ?? []) if (ref.kind === 'plan') visit(ref.index);
        state.set(index, 'done');
    };
    for (let i = 0; i < plan.tasks.length; i++) visit(i);
    return resolved;
}

function withInstructions(prompt: string, agent: Pick<Agent, 'name' | 'instructions'>): string {
    const text = agent.instructions.trim();
    if (!text) return prompt;
    return `## Agent instructions: ${agent.name}\n\n${text}\n\n---\n\n${prompt}`;
}

/** Build a Plan service over the database, repositories and runner registry. */
export function newPlanService(input: PlanServiceInput): PlanService {
    const { db, repo, registry } = input;
    const goals = newGoalService(repo);
    const issues = newIssueService(repo, { bus: input.bus });
    const agents = newAgentService({ agents: repo.agents });
    const approvals = newApprovalService({ approvals: repo.approvals, bus: input.bus });
    const runs = repo.run;
    const activity = repo.activity;
    const runsRoot = input.runsRoot ?? join(dataDir(), 'runs');

    function targetProject(goal: { id: number; project: string | null }, requested?: string): string {
        if (goal.project !== null) {
            if (requested?.trim() && requested.trim() !== goal.project) {
                throw appError('plan/invalid', `goal ${goal.id} belongs to ${goal.project}, not ${requested.trim()}`);
            }
            return goal.project;
        }
        if (requested?.trim()) return requested.trim();
        const names = repo.access.allProjects().map((p) => p.name);
        if (names.length === 1) return names[0] as string;
        if (names.length === 0) throw appError('plan/invalid', 'no projects are registered yet; add one first');
        throw appError(
            'plan/invalid',
            `goal ${goal.id} is the mission across ${names.length} projects; pass a project to plan in (one of: ${names.join(', ')})`
        );
    }

    async function planGoal(request: Parameters<PlanService['planGoal']>[0]) {
        const goal = goals.require(request.goalId);
        const projectName = targetProject(goal, request.project);
        const row = getProject(db, projectName);
        if (!row) throw appError('plan/invalid', `unknown project: ${projectName}`);
        const project = loadProject(row.path);
        const ref = { name: projectName, path: row.path };
        const leadAgent = agents.forRole(ref, 'lead');
        const chosen = leadAgent ?? agents.forRole(ref, 'builder');
        const spec = project.agents.lead ?? project.agents.builder;
        if (!chosen || !spec) {
            throw appError(
                'plan/invalid',
                `no lead agent in ${projectName}; add .akoso/agents/lead.md or configure agents.lead`
            );
        }
        let runner: RunnerAdapter;
        try {
            runner = registry.runner(spec.runner);
        } catch (error) {
            throw appError('plan/invalid', error instanceof Error ? error.message : String(error));
        }
        const agentName = chosen.name;
        const instructions = chosen.source === 'file' ? chosen : undefined;
        const task = `goal-${goal.id}`;
        const run = runs.create({
            project: projectName,
            task,
            state: 'running',
            step: 'planning',
            createdBy: request.createdBy ?? null,
            data: { kind: 'plan', goalId: goal.id, agent: agentName },
        });
        const artifactDir = join(runsRoot, projectName, task, String(run.id));
        mkdirSync(artifactDir, { recursive: true });
        const currentRun = runs.update(run.id, { artifactDir });

        const chainLines = goals
            .goalChain({ goalId: goal.id })
            .map((g) => `- #${g.id} ${g.title} [${g.status}] (${g.project ?? 'mission'})`);
        const issueLines = repo.issue
            .list({ project: projectName })
            .slice(0, 200)
            .map(
                (issue) =>
                    `- ${issue.key} [${issue.status}] ${issue.title}${issue.assignee ? ` → @${issue.assignee}` : ''}`
            );
        const agentLines = agents
            .list(ref)
            .map(
                (agent) =>
                    `- ${agent.name} (role ${agent.role}${agent.paused ? ', paused' : ''}) — ${agent.runner}${agent.model ? `:${agent.model}` : ''}`
            );
        const basePrompt = leadPrompt({
            PROJECT: projectName,
            REPO: row.path,
            GOAL: `#${goal.id} ${goal.title} [${goal.status}]`,
            GOAL_BODY: goal.body.trim() || '(no goal body)',
            CHAIN: chainLines.join('\n') || '- (no goals)',
            ISSUES: issueLines.join('\n') || '- (no issues yet)',
            AGENTS: agentLines.join('\n') || '- (none)',
        });
        const prompt = instructions ? withInstructions(basePrompt, instructions) : basePrompt;
        let result: Awaited<ReturnType<typeof runAgentSession>>;
        try {
            result = await runAgentSession(db, {
                run: currentRun,
                role: 'lead',
                agent: agentName,
                runner,
                model: spec.model || undefined,
                prompt,
                cwd: row.path,
                skills: chosen.skills,
                projectPath: row.path,
                artifactDir,
                extraDirs: [],
                timeoutMs: spec.timeout_min * 60_000,
                env: { AKOSO_GOAL_ID: String(goal.id) },
                mcp: chosen.mcp,
                signal: request.signal,
                host: { envScript: project.isolation.env_script || undefined },
                onEvent: request.onEvent,
            });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            runs.update(run.id, { state: 'failed', finished: true, data: { error: message } });
            throw appError('plan/failed', `the lead could not plan: ${message}`);
        }
        if (!result.ok) {
            const message = result.error
                ? `${result.error.kind}: ${result.error.message}`
                : 'the lead exited with an error';
            runs.update(run.id, { state: 'failed', finished: true, data: { error: message } });
            throw appError('plan/failed', `the lead could not plan: ${message}`);
        }
        let plan: LeadPlan;
        try {
            plan = parseLeadPlan(result.finalText);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            runs.update(run.id, { state: 'failed', finished: true, data: { error: message } });
            throw error;
        }
        const existing = new Map(repo.issue.list({ project: projectName }).map((i) => [i.key.toLowerCase(), i.key]));
        const refs = resolveRefs(plan, existing);
        const created: Issue[] = [];
        for (let i = 0; i < plan.tasks.length; i++) {
            const task = plan.tasks[i] as PlanTask;
            const labels = Array.from(new Set([...task.labels.filter((l) => l !== 'draft'), 'draft']));
            const issue = issues.create(
                {
                    project: projectName,
                    title: task.title,
                    body: task.body,
                    acceptance: task.acceptance,
                    labels,
                    status: 'backlog',
                    priority: task.priority,
                    assignee: task.assignee,
                    goalId: goal.id,
                    source: 'plan',
                    sourceRef: `run:${run.id}`,
                    createdBy: agentName,
                },
                agentName
            );
            created.push(issue);
            activity.create({
                project: projectName,
                task: issue.key,
                actor: agentName,
                kind: 'issue.created',
                message: `lead planned ${issue.key}: ${issue.title}`,
                data: { goalId: goal.id, runId: run.id },
            });
        }
        for (let i = 0; i < created.length; i++) {
            const issue = created[i] as Issue;
            for (const refItem of refs[i] ?? []) {
                const blockerKey = refItem.kind === 'plan' ? (created[refItem.index] as Issue).key : refItem.key;
                const updated = issues.addBlocker(projectName, issue.key, blockerKey, agentName);
                created[i] = updated;
            }
        }
        // Refresh after blockers so returned issues carry blockedBy.
        const saved = created.map((issue) => issues.require(projectName, issue.key));
        const approval = approvals.create({
            project: projectName,
            kind: 'plan',
            subject: `goal:${goal.id}`,
            requestedBy: request.requestedBy ?? request.actor ?? null,
            payload: {
                goalId: goal.id,
                project: projectName,
                runId: run.id,
                agent: agentName,
                requesterAgent: agentName,
                summary: plan.summary,
                issueIds: saved.map((i) => i.id),
                issueKeys: saved.map((i) => i.key),
            },
        });
        const agentApprovals = (plan.agents ?? []).map((proposed) =>
            approvals.create({
                project: projectName,
                kind: 'agent',
                subject: `agent:${proposed.name}`,
                requestedBy: request.requestedBy ?? request.actor ?? agentName,
                payload: {
                    project: projectName,
                    name: proposed.name,
                    role: proposed.role,
                    runner: proposed.runner,
                    model: proposed.model,
                    skills: proposed.skills,
                    manager: proposed.manager,
                    timeout_min: proposed.timeout_min,
                    heartbeat_min: proposed.heartbeat_min,
                    wake_on: proposed.wake_triggers,
                    instructions: proposed.instructions,
                    requesterAgent: agentName,
                    summary: `Create agent ${proposed.name} (${proposed.role}, ${proposed.runner})`,
                },
            })
        );
        activity.create({
            project: projectName,
            task: null,
            actor: request.requestedBy ?? request.actor ?? agentName,
            kind: 'goal.planned',
            message: `lead drafted ${saved.length} issue${saved.length === 1 ? '' : 's'} for goal ${goal.id}: ${goal.title}`,
            data: {
                goalId: goal.id,
                approvalId: approval.id,
                agentApprovalIds: agentApprovals.map((a) => a.id),
                runId: run.id,
                issueKeys: saved.map((i) => i.key),
            },
        });
        runs.update(run.id, {
            state: 'done',
            finished: true,
            data: {
                approvalId: approval.id,
                agentApprovalIds: agentApprovals.map((a) => a.id),
                issueKeys: saved.map((i) => i.key),
                summary: plan.summary,
            },
        });
        return {
            goalId: goal.id,
            project: projectName,
            runId: run.id,
            approvalId: approval.id,
            approval,
            ...(agentApprovals.length ? { agentApprovalIds: agentApprovals.map((a) => a.id) } : {}),
            summary: plan.summary,
            plan,
            issues: saved,
        };
    }

    function approvePlan(request: Parameters<PlanService['approvePlan']>[0]) {
        const goal = goals.require(request.goalId);
        const subject = `goal:${goal.id}`;
        const drafts = issues
            .list({ goalId: goal.id, label: 'draft', status: 'backlog' })
            .sort((a, b) => (a.project === b.project ? a.id - b.id : a.project.localeCompare(b.project)));
        const pending = approvals.list({ kind: 'plan', status: 'pending', subject });
        if (!drafts.length && !pending.length) {
            throw appError('plan/invalid', `goal ${goal.id} has no draft plan to approve`);
        }
        const actor = request.actor;
        const updated: Issue[] = drafts.map((issue) =>
            issues.update(
                issue.project,
                issue.key,
                { status: 'todo', labels: issue.labels.filter((label) => label !== 'draft') },
                actor
            )
        );
        const decided = pending.map((approval) =>
            approvals.decide(approval.id, {
                status: 'approved',
                decidedBy: actor ?? null,
                ...(request.note !== undefined ? { note: request.note } : {}),
            })
        );
        const approval: Approval | null = decided[0] ?? null;
        const projects = new Set<string>();
        if (goal.project) projects.add(goal.project);
        for (const issue of drafts) projects.add(issue.project);
        for (const row of pending) if (row.project) projects.add(row.project);
        const message = `approved plan for goal ${goal.id}: ${goal.title} (${updated.length} issue${
            updated.length === 1 ? '' : 's'
        } to todo)`;
        const data = {
            goalId: goal.id,
            approvalIds: decided.map((a) => a.id),
            issueKeys: updated.map((i) => i.key),
        };
        if (!projects.size) {
            activity.create({ project: null, task: null, actor: actor ?? null, kind: 'goal.approved', message, data });
        } else {
            for (const project of projects) {
                activity.create({
                    project,
                    task: null,
                    actor: actor ?? null,
                    kind: 'goal.approved',
                    message,
                    data,
                });
            }
        }
        return { goalId: goal.id, approvalId: approval?.id ?? null, approval, issues: updated };
    }

    return { planGoal, approvePlan };
}
