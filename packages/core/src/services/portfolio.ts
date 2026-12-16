/**
 * Portfolio service (T33): CRUD, project assignment, visibility filtering,
 * mission goal integration, combined overview/board data and org chart.
 * Mutations are instance-admin only; reads are filtered to visible projects.
 */

import { ISSUE_STATUSES, type IssueStatus } from '@akoso/db';
import { appError } from '@akoso/shared';
import { newAccessRepository } from '../repositories/access';
import { newActivityRepository } from '../repositories/activity';
import { newAgentRepository } from '../repositories/agent';
import { newBudgetRepository } from '../repositories/budget';
import { newCostRepository } from '../repositories/cost';
import { newGoalRepository } from '../repositories/goal';
import { newIssueRepository } from '../repositories/issue';
import { newPortfolioRepository } from '../repositories/portfolio';
import { newRunRepository } from '../repositories/run';
import type { AccessUser } from '../types/access';
import type { BudgetStatus } from '../types/budget';
import { OPEN_STATUSES } from '../types/issue';
import {
    DEFAULT_PORTFOLIO_ID,
    type NewPortfolio,
    type Portfolio,
    type PortfolioBoard,
    type PortfolioBoardFilter,
    type PortfolioDetail,
    type PortfolioOrgAgent,
    type PortfolioPatch,
    type PortfolioProjectInfo,
    type PortfolioProjectRow,
    type PortfolioService,
    type PortfolioServiceDeps,
    type PortfolioStatusCounts,
    type PortfolioSummary,
} from '../types/portfolio';
import { isInstanceAdmin, newAccessService } from './access';
import { newBudgetService } from './budget';
import { newGoalService } from './goal';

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

const OPEN = new Set<string>(OPEN_STATUSES);

function slugify(value: string): string {
    const slug = value
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
    return slug || 'portfolio';
}

function emptyStatusCounts(): Record<IssueStatus, number> {
    return Object.fromEntries(ISSUE_STATUSES.map((status) => [status, 0])) as Record<IssueStatus, number>;
}

function summarizeCounts(statuses: Record<IssueStatus, number>): PortfolioStatusCounts {
    let total = 0;
    let open = 0;
    let blocked = 0;
    let done = 0;
    let cancelled = 0;
    for (const status of ISSUE_STATUSES) {
        const count = statuses[status] ?? 0;
        total += count;
        if (OPEN.has(status)) open += count;
        if (status === 'blocked') blocked += count;
        if (status === 'done') done += count;
        if (status === 'cancelled') cancelled += count;
    }
    return {
        total,
        open,
        inProgress: statuses.in_progress ?? 0,
        blocked,
        done,
        cancelled,
        statuses,
    };
}

function periodBounds(now: Date | number): { period: string; from: string; to: string } {
    const date = new Date(now);
    if (Number.isNaN(date.getTime())) throw appError('portfolio/invalid', 'invalid time');
    const period = date.toISOString().slice(0, 7);
    const year = Number(period.slice(0, 4));
    const month = Number(period.slice(5, 7));
    const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return { period, from: `${period}-01`, to: `${period}-${String(days).padStart(2, '0')}` };
}

export function newPortfolioService(deps: PortfolioServiceDeps): PortfolioService {
    const portfolios = deps.portfolios;
    const goals = deps.goals;

    function assertAdmin(user: AccessUser): void {
        if (!isInstanceAdmin(user)) {
            throw appError('access/forbidden', 'only an instance admin can manage portfolios');
        }
    }

    function uniqueId(name: string): string {
        const base = slugify(name);
        if (base !== DEFAULT_PORTFOLIO_ID && !portfolios.get(base)) return base;
        for (let n = 2; ; n++) {
            const candidate = `${base}-${n}`;
            if (candidate !== DEFAULT_PORTFOLIO_ID && !portfolios.get(candidate)) return candidate;
        }
    }

    function assertUniqueName(name: string, exceptId?: string): void {
        const lower = name.toLowerCase();
        const clash = portfolios.list().find((p) => p.id !== exceptId && p.name.toLowerCase() === lower);
        if (clash) throw appError('portfolio/conflict', `a portfolio named ${clash.name} already exists`);
    }

    function cleanName(value: string): string {
        const name = value.trim();
        if (!name) throw appError('portfolio/invalid', 'a portfolio needs a name');
        if (name.length > 120) throw appError('portfolio/invalid', 'portfolio name is too long');
        return name;
    }

    function aggregateCounts(projectNames: string[]): PortfolioStatusCounts {
        const statuses = emptyStatusCounts();
        for (const name of projectNames) {
            const counts = deps.issues.counts(name);
            for (const status of ISSUE_STATUSES) statuses[status] += counts[status] ?? 0;
        }
        return summarizeCounts(statuses);
    }

    function requireVisible(
        user: AccessUser,
        id: string
    ): { portfolio: Portfolio; rows: PortfolioProjectRow[]; projectNames: string[]; admin: boolean } {
        const portfolio = portfolios.get(id);
        if (!portfolio) throw appError('portfolio/not-found', `no portfolio ${id}`);
        const admin = isInstanceAdmin(user);
        const visible = new Set(deps.access.visibleProjects(user));
        const rows = portfolios.projects(id).filter((row) => admin || visible.has(row.name));
        if (!admin && rows.length === 0) throw appError('portfolio/not-found', `no portfolio ${id}`);
        return { portfolio, rows, projectNames: rows.map((row) => row.name), admin };
    }

    function reparentProjectGoals(project: string, fromPortfolio: string, toPortfolio: string, actor?: string): void {
        if (fromPortfolio === toPortfolio) return;
        const fromMission = goals.mission(fromPortfolio);
        const toMission = goals.mission(toPortfolio);
        const projectGoals = goals.list({ project });
        for (const goal of projectGoals) {
            if (goal.parentId === fromMission?.id || goal.parentId === null) {
                goals.update(goal.id, { parentId: toMission?.id ?? null }, actor);
            }
        }
    }

    function moveProject(project: string, toPortfolio: string, actor?: string): void {
        const from = portfolios.projectPortfolio(project) ?? DEFAULT_PORTFOLIO_ID;
        if (from === toPortfolio) return;
        portfolios.setProjectPortfolio(project, toPortfolio);
        reparentProjectGoals(project, from, toPortfolio, actor);
    }

    function list(user: AccessUser): PortfolioSummary[] {
        const admin = isInstanceAdmin(user);
        const visible = new Set(deps.access.visibleProjects(user));
        const out: PortfolioSummary[] = [];
        for (const portfolio of portfolios.list()) {
            const rows = portfolios.projects(portfolio.id);
            const names = rows.map((row) => row.name).filter((name) => admin || visible.has(name));
            if (!admin && names.length === 0) continue;
            out.push({
                ...portfolio,
                projects: names,
                counts: aggregateCounts(names),
                mission: goals.mission(portfolio.id),
            });
        }
        return out;
    }

    function require(id: string): Portfolio {
        return portfolios.require(id);
    }

    function create(user: AccessUser, input: NewPortfolio, actor?: string): Portfolio {
        assertAdmin(user);
        const name = cleanName(input.name);
        assertUniqueName(name);
        let id = uniqueId(name);
        if (id === DEFAULT_PORTFOLIO_ID || portfolios.get(id)) id = uniqueId(`${name}-portfolio`);
        const description = input.description?.trim() ?? '';
        const who = actor ?? input.createdBy ?? null;
        const saved = portfolios.create({ id, name, description, createdBy: who });
        try {
            goals.create(
                {
                    title: input.missionTitle?.trim() || name,
                    body: input.missionBody ?? description,
                    project: null,
                    portfolioId: id,
                },
                who ?? undefined
            );
        } catch (error) {
            portfolios.delete(id);
            throw error;
        }
        return saved;
    }

    function update(user: AccessUser, id: string, patch: PortfolioPatch, actor?: string): Portfolio {
        assertAdmin(user);
        portfolios.require(id);
        const next: { name?: string; description?: string; updatedBy?: string | null } = { updatedBy: actor ?? null };
        if (patch.name !== undefined) {
            const name = cleanName(patch.name);
            assertUniqueName(name, id);
            next.name = name;
        }
        if (patch.description !== undefined) next.description = patch.description.trim();
        let saved = portfolios.update(id, next);
        if (patch.missionTitle !== undefined || patch.missionBody !== undefined) {
            const mission = goals.mission(id);
            if (mission) {
                goals.update(
                    mission.id,
                    {
                        ...(patch.missionTitle !== undefined ? { title: patch.missionTitle } : {}),
                        ...(patch.missionBody !== undefined ? { body: patch.missionBody } : {}),
                    },
                    actor
                );
            } else {
                goals.create(
                    {
                        title: patch.missionTitle?.trim() || saved.name,
                        body: patch.missionBody ?? saved.description,
                        project: null,
                        portfolioId: id,
                    },
                    actor
                );
            }
        }
        saved = portfolios.require(id);
        return saved;
    }

    function remove(user: AccessUser, id: string): boolean {
        assertAdmin(user);
        const portfolio = portfolios.require(id);
        if (portfolio.id === DEFAULT_PORTFOLIO_ID) {
            throw appError('portfolio/conflict', 'the default portfolio cannot be deleted');
        }
        const assigned = portfolios.projects(id);
        if (assigned.length > 0) {
            throw appError(
                'portfolio/conflict',
                `portfolio ${portfolio.name} still has projects (${assigned.map((row) => row.name).join(', ')}); assign them to another portfolio first`
            );
        }
        const mission = goals.mission(id);
        if (mission) goals.delete(mission.id);
        return portfolios.delete(id);
    }

    function assignProject(user: AccessUser, id: string, project: string): Portfolio {
        assertAdmin(user);
        const portfolio = portfolios.require(id);
        if (!portfolios.projectExists(project)) throw appError('portfolio/not-found', `no project ${project}`);
        moveProject(project, portfolio.id);
        return portfolio;
    }

    function unassignProject(user: AccessUser, id: string, project: string): Portfolio {
        assertAdmin(user);
        const portfolio = portfolios.require(id);
        if (portfolio.id === DEFAULT_PORTFOLIO_ID) {
            throw appError(
                'portfolio/conflict',
                'cannot remove a project from the default portfolio; assign it to another portfolio'
            );
        }
        if (!portfolios.projectExists(project)) throw appError('portfolio/not-found', `no project ${project}`);
        if (portfolios.projectPortfolio(project) !== portfolio.id) {
            throw appError('portfolio/invalid', `project ${project} is not in portfolio ${id}`);
        }
        moveProject(project, DEFAULT_PORTFOLIO_ID);
        return portfolio;
    }

    function setProjects(user: AccessUser, id: string, projects: string[]): Portfolio {
        assertAdmin(user);
        const portfolio = portfolios.require(id);
        if (!Array.isArray(projects)) throw appError('portfolio/invalid', 'projects must be an array of names');
        const wanted = [...new Set(projects.map((name) => name.trim()).filter(Boolean))];
        for (const name of wanted) {
            if (!portfolios.projectExists(name)) throw appError('portfolio/not-found', `no project ${name}`);
        }
        const current = new Set(portfolios.projects(id).map((row) => row.name));
        const desired = new Set(wanted);
        for (const name of wanted) {
            if (!current.has(name)) moveProject(name, portfolio.id);
        }
        if (portfolio.id !== DEFAULT_PORTFOLIO_ID) {
            for (const name of current) {
                if (!desired.has(name)) moveProject(name, DEFAULT_PORTFOLIO_ID);
            }
        }
        return portfolios.require(id);
    }

    function budgetFor(id: string, now?: Date | number): BudgetStatus | null {
        const statuses = deps.budget.status(now);
        return (
            statuses.find((item) => {
                if (item.scope !== 'portfolio') return false;
                if (item.target === id) return true;
                const resolved = portfolios.findByTarget(item.target);
                return resolved?.id === id;
            }) ?? null
        );
    }

    function orgChart(
        projects: string[],
        taskIssues: ReturnType<PortfolioServiceDeps['issues']['list']>,
        runs: ReturnType<PortfolioServiceDeps['runs']['list']>
    ) {
        const issueByKey = new Map(taskIssues.map((issue) => [`${issue.project}\u0000${issue.key}`, issue]));
        const assignedOpen = new Map<string, number>();
        for (const issue of taskIssues) {
            if (!issue.assignee || !OPEN.has(issue.status)) continue;
            const key = `${issue.project}\u0000${issue.assignee}`;
            assignedOpen.set(key, (assignedOpen.get(key) ?? 0) + 1);
        }
        const activeRuns = runs.filter((run) => ACTIVE_RUN_STATES.has(run.state));
        const agents: PortfolioOrgAgent[] = [];
        for (const project of projects) {
            for (const agent of deps.agents.list(project)) {
                const current = activeRuns.find((run) => {
                    if (run.project !== project) return false;
                    if (run.agent === agent.name) return true;
                    if (!run.task) return false;
                    const issue = issueByKey.get(`${project}\u0000${run.task}`);
                    return issue?.assignee === agent.name;
                });
                agents.push({
                    project: agent.project,
                    name: agent.name,
                    role: agent.role,
                    runner: agent.runner,
                    model: agent.model,
                    manager: agent.manager,
                    paused: agent.paused,
                    heartbeatMin: agent.heartbeatMin,
                    currentTask: current?.task || null,
                    assignedOpenIssues: assignedOpen.get(`${project}\u0000${agent.name}`) ?? 0,
                    running: Boolean(current),
                });
            }
        }
        return agents;
    }

    function detail(user: AccessUser, id: string, now: Date | number = Date.now()): PortfolioDetail {
        const { portfolio, rows, projectNames } = requireVisible(user, id);
        const counts = aggregateCounts(projectNames);
        const goalTree = goals.tree(projectNames, portfolio.id);
        const missionGoal =
            goalTree.find((node) => node.project === null && node.portfolioId === portfolio.id) ??
            goals.mission(portfolio.id);
        const allIssues = projectNames.length ? deps.issues.list({ projects: projectNames }) : [];
        const runs = projectNames.length ? deps.runs.list({ projects: projectNames, limit: 300 }) : [];
        const activeRuns = runs.filter((run) => ACTIVE_RUN_STATES.has(run.state)).slice(0, 20);
        const recentRuns = runs.filter((run) => !ACTIVE_RUN_STATES.has(run.state)).slice(0, 12);
        const activity = projectNames.length ? deps.activity.list({ projects: projectNames, limit: 20 }) : [];
        const bounds = periodBounds(now);
        const totals = deps.cost.totals({
            projects: projectNames,
            from: bounds.from,
            to: bounds.to,
        });
        const projects: PortfolioProjectInfo[] = rows.map((row) => ({
            ...row,
            counts: summarizeCounts(deps.issues.counts(row.name)).statuses,
        }));
        return {
            portfolio,
            projects,
            missionGoal,
            goalTree,
            budgetStatus: budgetFor(portfolio.id, now),
            orgChart: orgChart(projectNames, allIssues, runs),
            counts,
            activeRuns,
            recentRuns,
            activity,
            costs: {
                period: bounds.period,
                spendUsd: totals.costUsd,
                tokensTotal: totals.tokensTotal,
                runs: totals.runs,
            },
            problems: deps.problems?.(projectNames) ?? [],
        };
    }

    function board(user: AccessUser, id: string, filter: PortfolioBoardFilter = {}): PortfolioBoard {
        const { portfolio, projectNames } = requireVisible(user, id);
        if (filter.project && !projectNames.includes(filter.project)) {
            throw appError('portfolio/not-found', `no project ${filter.project} in portfolio ${id}`);
        }
        const issues = deps.issues.list({
            projects: projectNames,
            ...(filter.project ? { project: filter.project } : {}),
            ...(filter.status !== undefined ? { status: filter.status } : {}),
            ...(filter.text ? { text: filter.text } : {}),
        });
        const limit =
            filter.limit !== undefined && Number.isFinite(filter.limit) && filter.limit > 0
                ? Math.floor(filter.limit)
                : issues.length;
        return { portfolio, projects: projectNames, issues: issues.slice(0, limit) };
    }

    return {
        list,
        require,
        create,
        update,
        remove,
        assignProject,
        unassignProject,
        setProjects,
        detail,
        board,
    };
}

/** Build a portfolio service directly from a DB handle (CLI and tests). */
export function newPortfolioServiceFromDb({
    DB,
    problems,
}: {
    DB: Parameters<typeof newPortfolioRepository>[0]['DB'];
    problems?: (projects: string[]) => import('../types/diagnosis').Problem[];
}): PortfolioService {
    const portfolioRepo = newPortfolioRepository({ DB });
    const goalRepo = newGoalRepository({ DB });
    const issueRepo = newIssueRepository({ DB });
    const accessRepo = newAccessRepository({ DB });
    const goalService = newGoalService({ goals: goalRepo, issue: issueRepo, portfolios: portfolioRepo });
    return newPortfolioService({
        portfolios: portfolioRepo,
        access: newAccessService({ access: accessRepo } as Parameters<typeof newAccessService>[0]),
        goals: goalService,
        issues: issueRepo,
        agents: newAgentRepository({ DB }),
        runs: newRunRepository({ DB }),
        activity: newActivityRepository({ DB }),
        cost: newCostRepository({ DB }),
        budget: newBudgetService({
            budgets: newBudgetRepository({ DB }),
            cost: newCostRepository({ DB }),
            portfolios: portfolioRepo,
        }),
        problems,
    });
}
