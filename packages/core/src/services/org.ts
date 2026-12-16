/**
 * Org chart service (T34): aggregates named agents across visible projects,
 * resolves manager hierarchy, and computes working/idle/paused status with
 * the current task from active runs or assigned issues.
 */

import { appError } from '@akoso/shared';
import type { AccessUser } from '../types/access';
import type { Agent } from '../types/agent';
import type {
    OrgAgent,
    OrgAgentStatus,
    OrgChart,
    OrgChartOptions,
    OrgNode,
    OrgService,
    OrgServiceDeps,
    OrgTask,
} from '../types/org';
import type { Run } from '../types/run';
import { isInstanceAdmin } from './access';

const ACTIVE_RUN_STATES = new Set([
    'queued',
    'briefing',
    'researching',
    'building',
    'checking',
    'verifying',
    'fixing',
    'merging',
]);

const OPEN = new Set<string>(['backlog', 'todo', 'in_progress', 'in_review', 'blocked']);
const TASK_STATUS_ORDER: Record<string, number> = {
    in_progress: 0,
    in_review: 1,
    todo: 2,
    backlog: 3,
    blocked: 4,
};

const agentKey = (project: string, name: string): string => `${project}\u0000${name}`;

function compareAgents(a: { project: string; name: string }, b: { project: string; name: string }): number {
    return a.project.localeCompare(b.project) || a.name.localeCompare(b.name);
}

function statusCounts(agents: OrgAgent[]): OrgChart['counts'] {
    const counts = { total: agents.length, working: 0, idle: 0, paused: 0 };
    for (const agent of agents) {
        if (agent.status === 'working') counts.working++;
        else if (agent.status === 'paused') counts.paused++;
        else counts.idle++;
    }
    return counts;
}

function runTitle(run: Run): string {
    const title = run.data?.title;
    if (typeof title === 'string' && title.trim()) return title.trim();
    if (run.task) return run.task;
    if (run.agent) return `heartbeat · ${run.agent}`;
    return `run #${run.id}`;
}

export function newOrgService(deps: OrgServiceDeps): OrgService {
    function resolveProjects(
        user: AccessUser,
        options: OrgChartOptions
    ): { projects: string[]; portfolioId: string | null } {
        const visible = deps.access.visibleProjects(user);
        const visibleSet = new Set(visible);
        const admin = isInstanceAdmin(user);
        let projects = [...visible];
        let portfolioId: string | null = null;

        if (options.portfolio) {
            const portfolio = deps.portfolios.get(options.portfolio) ?? deps.portfolios.findByTarget(options.portfolio);
            if (!portfolio) throw appError('org/not-found', `no portfolio ${options.portfolio}`);
            const rows = deps.portfolios.projects(portfolio.id);
            const allowed = rows.map((row) => row.name).filter((name) => visibleSet.has(name));
            if (!admin && allowed.length === 0) {
                throw appError('org/not-found', `no portfolio ${options.portfolio}`);
            }
            projects = allowed;
            portfolioId = portfolio.id;
        }

        if (options.project) {
            deps.access.assertCan(user, options.project, 'view');
            if (portfolioId !== null) {
                const rows = deps.portfolios.projects(portfolioId).map((row) => row.name);
                if (!rows.includes(options.project)) {
                    throw appError('org/not-found', `no project ${options.project} in portfolio ${portfolioId}`);
                }
            }
            projects = projects.includes(options.project) ? [options.project] : [];
        }

        return { projects: [...new Set(projects)].sort(), portfolioId };
    }

    function buildAgents(projects: string[]): OrgAgent[] {
        if (!projects.length) return [];
        const issues = deps.issues.list({ projects });
        const runs = deps.runs.list({ projects, limit: 1000 });
        const issueByKey = new Map(issues.map((issue) => [agentKey(issue.project, issue.key), issue]));
        const activeRuns = runs.filter((run) => ACTIVE_RUN_STATES.has(run.state));
        const assignedOpen = new Map<string, number>();

        for (const issue of issues) {
            if (!issue.assignee || !OPEN.has(issue.status)) continue;
            const key = agentKey(issue.project, issue.assignee);
            assignedOpen.set(key, (assignedOpen.get(key) ?? 0) + 1);
        }

        const all: Agent[] = [];
        for (const project of projects) all.push(...deps.agents.list(project));
        all.sort(compareAgents);

        // Resolve managers against the visible agents: same project first, then any project.
        const byProjectName = new Map<string, Agent>();
        const byName = new Map<string, Agent[]>();
        for (const agent of all) {
            byProjectName.set(agentKey(agent.project, agent.name), agent);
            const list = byName.get(agent.name) ?? [];
            list.push(agent);
            byName.set(agent.name, list);
        }

        function managerOf(agent: Agent): Agent | null {
            const name = agent.manager?.trim();
            if (!name || name === agent.name) return null;
            const sameProject = byProjectName.get(agentKey(agent.project, name));
            if (sameProject) return sameProject;
            const candidates = (byName.get(name) ?? []).filter((item) => item.name !== agent.name);
            return candidates[0] ?? null;
        }

        function taskFor(agent: Agent): { task: OrgTask | null; activeRun: boolean } {
            const activeRun =
                activeRuns.find(
                    (run) => run.project === agent.project && run.kind !== 'task' && run.agent === agent.name
                ) ??
                activeRuns.find((run) => {
                    if (run.project !== agent.project) return false;
                    if (run.agent === agent.name) return true;
                    if (!run.task) return false;
                    const issue = issueByKey.get(agentKey(agent.project, run.task));
                    return issue?.assignee === agent.name;
                });
            if (activeRun) {
                const issue = activeRun.task ? issueByKey.get(agentKey(agent.project, activeRun.task)) : undefined;
                const key =
                    activeRun.task || (activeRun.kind === 'heartbeat' ? `run-${activeRun.id}` : `run-${activeRun.id}`);
                return {
                    activeRun: true,
                    task: {
                        kind: 'run',
                        project: agent.project,
                        key,
                        title: issue?.title ?? runTitle(activeRun),
                        status: activeRun.state,
                        ...(issue ? { issueKey: issue.key } : {}),
                        runId: activeRun.id,
                    },
                };
            }
            const assigned = issues
                .filter(
                    (issue) =>
                        issue.project === agent.project &&
                        issue.assignee === agent.name &&
                        issue.status !== 'done' &&
                        issue.status !== 'cancelled'
                )
                .sort(
                    (a, b) =>
                        (TASK_STATUS_ORDER[a.status] ?? 99) - (TASK_STATUS_ORDER[b.status] ?? 99) ||
                        a.priority - b.priority ||
                        a.id - b.id
                );
            const issue = assigned[0];
            if (!issue) return { task: null, activeRun: false };
            return {
                activeRun: false,
                task: {
                    kind: 'issue',
                    project: issue.project,
                    key: issue.key,
                    title: issue.title,
                    status: issue.status,
                    issueKey: issue.key,
                },
            };
        }

        return all.map((agent): OrgAgent => {
            const manager = managerOf(agent);
            const { task, activeRun } = taskFor(agent);
            const inProgress = task?.kind === 'issue' && task.status === 'in_progress';
            const working = !agent.paused && (activeRun || inProgress);
            const status: OrgAgentStatus = agent.paused ? 'paused' : working ? 'working' : 'idle';
            return {
                key: agentKey(agent.project, agent.name),
                project: agent.project,
                name: agent.name,
                role: agent.role,
                runner: agent.runner,
                model: agent.model,
                paused: agent.paused,
                status,
                working,
                currentTask: task,
                manager: manager ? { project: manager.project, name: manager.name } : null,
                openAssignedIssues: assignedOpen.get(agentKey(agent.project, agent.name)) ?? 0,
            };
        });
    }

    function buildTree(agents: OrgAgent[]): OrgNode[] {
        const nodes = new Map<string, OrgNode>();
        for (const agent of agents) nodes.set(agent.key, { ...agent, children: [] });
        const parentOf = new Map<string, string>();
        for (const agent of agents) {
            if (!agent.manager) continue;
            const parentKey = agentKey(agent.manager.project, agent.manager.name);
            if (!nodes.has(parentKey) || parentKey === agent.key) continue;
            parentOf.set(agent.key, parentKey);
        }
        // Break manager cycles: every node in a cycle becomes a root.
        for (const agent of agents) {
            const path: string[] = [];
            const seen = new Set<string>();
            let cursor: string | undefined = agent.key;
            while (cursor) {
                if (seen.has(cursor)) {
                    for (const key of path.slice(path.indexOf(cursor))) parentOf.delete(key);
                    break;
                }
                seen.add(cursor);
                path.push(cursor);
                cursor = parentOf.get(cursor);
            }
        }
        const roots: OrgNode[] = [];
        for (const agent of agents) {
            const node = nodes.get(agent.key) as OrgNode;
            const parentKey = parentOf.get(agent.key);
            const parent = parentKey ? nodes.get(parentKey) : undefined;
            if (parent) parent.children.push(node);
            else roots.push(node);
        }
        return roots;
    }

    function chart(user: AccessUser, options: OrgChartOptions = {}): OrgChart {
        const { projects, portfolioId } = resolveProjects(user, options);
        const agents = buildAgents(projects);
        return {
            projects,
            portfolioId,
            agents,
            roots: buildTree(agents),
            counts: statusCounts(agents),
        };
    }

    return { chart };
}
