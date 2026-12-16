/**
 * Named agents service: merges `.akoso/agents/*.md` files with the legacy
 * `agents` config (files take precedence) and syncs the result into the
 * `agents` table. Paused flags survive syncs. Agent controls pause/resume,
 * reassign open issues, and terminate live runs (T27).
 */

import { loadProject, readAgentFiles } from '@akoso/config';
import { appError, killTree, nowIso, pidAlive } from '@akoso/shared';
import { newActivityRepository } from '../repositories/activity';
import { newIssueRepository } from '../repositories/issue';
import { newRunRepository } from '../repositories/run';
import type {
    Agent,
    AgentProject,
    AgentReassignResult,
    AgentRepository,
    AgentService,
    AgentServiceInput,
    AgentSyncInput,
    AgentTerminateResult,
} from '../types/agent';
import { CLOSED_STATUSES } from '../types/issue';

export type { AgentServiceInput };

/** Task run states that still count as an in-flight run for the assigned agent. */
const LIVE_TASK_STATES = new Set([
    'queued',
    'briefing',
    'researching',
    'building',
    'checking',
    'verifying',
    'fixing',
    'merging',
    'built',
    'waiting',
]);

const TERMINAL_HEARTBEAT_STATES = new Set(['done', 'failed', 'stopped']);

export function newAgentService(input: AgentServiceInput): AgentService {
    const repo = input.agents;
    const issues = input.issues ?? (input.db ? newIssueRepository({ DB: input.db }) : undefined);
    const runs = input.runs ?? (input.db ? newRunRepository({ DB: input.db }) : undefined);
    const activity = input.activity ?? (input.db ? newActivityRepository({ DB: input.db }) : undefined);
    const bus = input.bus;

    function definitions(project: AgentProject): AgentSyncInput[] {
        const files = readAgentFiles(project.path);
        const config = loadProject(project.path);
        const rows: AgentSyncInput[] = [];
        for (const file of files) {
            rows.push({
                name: file.name,
                role: file.role,
                runner: file.runner,
                model: file.model,
                skills: file.skills,
                manager: file.manager,
                timeoutMin: file.timeout_min,
                heartbeatMin: file.heartbeat_min,
                wakeTriggers: file.wake_triggers,
                mcp: file.mcp,
                instructions: file.instructions,
                source: 'file',
            });
        }
        const fileNames = new Set(files.map((file) => file.name));
        const fileRoles = new Set(files.map((file) => file.role));
        for (const [role, spec] of Object.entries(config.agents)) {
            if (fileRoles.has(role) || fileNames.has(role)) continue;
            rows.push({
                name: role,
                role,
                runner: spec.runner,
                model: spec.model,
                skills: [],
                manager: null,
                timeoutMin: spec.timeout_min,
                heartbeatMin: 0,
                wakeTriggers: [],
                mcp: {},
                instructions: '',
                source: 'config',
            });
        }
        return rows;
    }

    function sync(project: AgentProject): Agent[] {
        return repo.sync(project.name, definitions(project));
    }

    function list(project: AgentProject): Agent[] {
        return sync(project);
    }

    function get(project: AgentProject, name: string): Agent | null {
        sync(project);
        return repo.get(project.name, name);
    }

    function forRole(project: AgentProject, role: string): Agent | undefined {
        const all = sync(project);
        const matches = all.filter((agent) => agent.role === role);
        const named = matches.find((agent) => agent.name === role);
        if (named) return named;
        const fromFile = matches.find((agent) => agent.source === 'file');
        return fromFile ?? matches[0];
    }

    function record(
        project: AgentProject,
        actor: string | null | undefined,
        kind: string,
        message: string,
        data: Record<string, unknown>
    ): void {
        activity?.create({
            project: project.name,
            task: null,
            actor: actor ?? null,
            kind,
            message,
            data,
        });
    }

    function setPaused(project: AgentProject, name: string, paused: boolean, actor?: string | null): Agent {
        sync(project);
        const updated = repo.setPaused(project.name, name, paused);
        if (!updated) throw appError('agent/not-found', `no agent ${name} in ${project.name}`);
        record(project, actor, paused ? 'agent.paused' : 'agent.resumed', `${name} ${paused ? 'paused' : 'resumed'}`, {
            agent: name,
        });
        void bus?.emit(
            paused
                ? { type: 'agent.paused', project: project.name, name, actor: actor ?? null }
                : { type: 'agent.resumed', project: project.name, name, actor: actor ?? null }
        );
        return updated;
    }

    function pauseAgent(project: AgentProject, name: string, actor?: string | null): Agent {
        return setPaused(project, name, true, actor);
    }

    function resumeAgent(project: AgentProject, name: string, actor?: string | null): Agent {
        return setPaused(project, name, false, actor);
    }

    function requireIssues(what: string) {
        if (!issues) throw appError('agent/unavailable', `${what} needs issue storage`);
        return issues;
    }

    function requireRuns(what: string) {
        if (!runs) throw appError('agent/unavailable', `${what} needs run storage`);
        return runs;
    }

    function reassignAgent(
        project: AgentProject,
        fromRaw: string,
        toRaw: string,
        actor?: string | null
    ): AgentReassignResult {
        const from = fromRaw.trim();
        const to = toRaw.trim();
        if (!from || !to) throw appError('agent/invalid', 'reassign needs an agent and a target agent');
        sync(project);
        if (!repo.get(project.name, from)) throw appError('agent/not-found', `no agent ${from} in ${project.name}`);
        if (from === to) throw appError('agent/invalid', `cannot reassign ${from} to itself`);
        if (!repo.get(project.name, to)) throw appError('agent/not-found', `no agent ${to} in ${project.name}`);
        const issueRepo = requireIssues('reassign');
        const open = issueRepo
            .list({ project: project.name, assignee: from })
            .filter((issue) => !CLOSED_STATUSES.includes(issue.status));
        const moved = open.map((issue) =>
            issueRepo.update(project.name, issue.key, { assignee: to }, actor ?? undefined)
        );
        const keys = moved.map((issue) => issue.key);
        record(
            project,
            actor,
            'agent.reassigned',
            `reassigned ${moved.length} open issue${moved.length === 1 ? '' : 's'} from ${from} to ${to}`,
            { from, to, count: moved.length, issueKeys: keys }
        );
        void bus?.emit({
            type: 'agent.reassigned',
            project: project.name,
            from,
            to,
            count: moved.length,
            issueKeys: keys,
        });
        return { from, to, count: moved.length, keys, issues: moved };
    }

    function belongsToAgent(
        run: { kind: string; task: string; data: Record<string, unknown> },
        project: string,
        name: string
    ): boolean {
        if (run.kind !== 'task') return false;
        const issue = issues?.get(project, run.task);
        if (issue?.assignee === name) return true;
        for (const key of ['agent', 'builder_agent', 'assignee']) {
            const value = run.data[key];
            if (typeof value === 'string' && value.trim() === name) return true;
        }
        return false;
    }

    function terminateAgent(project: AgentProject, nameRaw: string, actor?: string | null): AgentTerminateResult {
        const name = nameRaw.trim();
        if (!name) throw appError('agent/invalid', 'terminate needs an agent name');
        sync(project);
        const current = repo.get(project.name, name);
        if (!current) throw appError('agent/not-found', `no agent ${name} in ${project.name}`);
        const runRepo = requireRuns('terminate');
        const issueRepo = requireIssues('terminate');
        const now = nowIso();
        const pids = new Set<number>();
        const runIds: number[] = [];
        const allRuns = runRepo.list({ project: project.name, limit: 1_000_000 });
        for (const run of allRuns) {
            if (run.kind === 'heartbeat') {
                if (run.agent !== name || TERMINAL_HEARTBEAT_STATES.has(run.state)) continue;
            } else if (run.kind !== 'task') {
                continue;
            } else if (!LIVE_TASK_STATES.has(run.state) || !belongsToAgent(run, project.name, name)) {
                continue;
            }
            const pid = Number(run.data.pid);
            if (Number.isFinite(pid) && pid > 0 && pid !== process.pid && pidAlive(pid)) {
                pids.add(pid);
                killTree(pid, false);
                setTimeout(() => {
                    if (pidAlive(pid)) killTree(pid, true);
                }, 300).unref?.();
            }
            runRepo.update(run.id, {
                state: 'stopped',
                step: 'agent terminated',
                data: {
                    error: `agent ${name} was terminated`,
                    error_kind: 'stopped',
                    terminated_by: actor ?? null,
                    terminated_at: now,
                },
                finished: true,
            });
            runIds.push(run.id);
            if (run.kind === 'task') {
                const issue = issueRepo.get(project.name, run.task);
                if (issue && !CLOSED_STATUSES.includes(issue.status)) {
                    if (issue.lockedBy) {
                        try {
                            issueRepo.release(project.name, issue.key, issue.lockedBy, undefined, actor ?? undefined);
                        } catch {
                            /* lock changed meanwhile; still settle the card below */
                        }
                    }
                    const refreshed = issueRepo.get(project.name, run.task);
                    if (refreshed && (refreshed.status === 'in_progress' || refreshed.status === 'in_review')) {
                        issueRepo.update(project.name, run.task, { status: 'todo' }, actor ?? undefined);
                    }
                }
            }
            void bus?.emit({
                type: 'run.state_changed',
                project: run.project,
                task: run.task,
                runId: run.id,
                from: run.state,
                to: 'stopped',
            });
            void bus?.emit({
                type: 'run.finished',
                project: run.project,
                task: run.task,
                runId: run.id,
                state: 'stopped',
                costUsd: run.costUsd,
            });
        }
        const updated = repo.setPaused(project.name, name, true) ?? { ...current, paused: true };
        record(
            project,
            actor,
            'agent.terminated',
            `terminated ${name}: stopped ${runIds.length} run${runIds.length === 1 ? '' : 's'} and paused`,
            { agent: name, stoppedRuns: runIds.length, runIds, pids: [...pids] }
        );
        void bus?.emit({
            type: 'agent.terminated',
            project: project.name,
            name,
            stoppedRuns: runIds.length,
            runIds,
            actor: actor ?? null,
        });
        return { agent: updated, stoppedRuns: runIds.length, runIds, pids: [...pids] };
    }

    return {
        sync,
        list,
        get,
        forRole,
        setPaused,
        pauseAgent,
        resumeAgent,
        reassignAgent,
        terminateAgent,
    };
}
