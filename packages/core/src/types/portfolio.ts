/** Portfolios (T33): a group of projects with a mission goal, budget and org chart. */

import type { IssueStatus } from '@akoso/db';
import type { AccessUser } from './access';
import type { Activity } from './activity';
import type { Agent } from './agent';
import type { BudgetStatus } from './budget';
import type { Problem } from './diagnosis';
import type { Goal, GoalNode } from './goal';
import type { Issue } from './issue';
import type { Run } from './run';

export const DEFAULT_PORTFOLIO_ID = 'default';

export interface Portfolio {
    /** URL/budget-safe id (slug); the built-in portfolio is "default". */
    id: string;
    name: string;
    description: string;
    createdBy: string | null;
    updatedBy: string | null;
    createdAt: string;
    updatedAt: string;
}

export interface NewPortfolio {
    name: string;
    description?: string;
    missionTitle?: string;
    missionBody?: string;
    createdBy?: string | null;
}

export interface PortfolioPatch {
    name?: string;
    description?: string;
    missionTitle?: string;
    missionBody?: string;
}

export interface PortfolioProjectRow {
    name: string;
    path: string;
    mode: string;
    portfolioId: string;
}

export interface PortfolioProjectInfo extends PortfolioProjectRow {
    counts: Record<IssueStatus, number>;
}

export interface PortfolioStatusCounts {
    total: number;
    open: number;
    inProgress: number;
    blocked: number;
    done: number;
    cancelled: number;
    statuses: Record<IssueStatus, number>;
}

export interface PortfolioOrgAgent {
    project: string;
    name: string;
    role: string;
    runner: string;
    model: string;
    manager: string | null;
    paused: boolean;
    heartbeatMin: number;
    /** Issue currently being worked on by this agent, if any. */
    currentTask: string | null;
    /** Open issues assigned to this agent in its project. */
    assignedOpenIssues: number;
    /** True while an active run is working for this agent. */
    running: boolean;
}

export interface PortfolioCostSummary {
    period: string;
    spendUsd: number;
    tokensTotal: number;
    runs: number;
}

export interface PortfolioSummary extends Portfolio {
    projects: string[];
    counts: PortfolioStatusCounts;
    mission: Goal | null;
}

export interface PortfolioDetail {
    portfolio: Portfolio;
    projects: PortfolioProjectInfo[];
    missionGoal: Goal | null;
    goalTree: GoalNode[];
    budgetStatus: BudgetStatus | null;
    orgChart: PortfolioOrgAgent[];
    counts: PortfolioStatusCounts;
    activeRuns: Run[];
    recentRuns: Run[];
    activity: Activity[];
    costs: PortfolioCostSummary;
    problems: Problem[];
}

export interface PortfolioBoardFilter {
    project?: string;
    status?: IssueStatus | IssueStatus[];
    text?: string;
    limit?: number;
}

export interface PortfolioBoard {
    portfolio: Portfolio;
    projects: string[];
    issues: Issue[];
}

export interface PortfolioRepository {
    get(id: string): Portfolio | null;
    require(id: string): Portfolio;
    /** Find by id/slug, exact legacy 'default' alias, or case-insensitive name. */
    findByTarget(target: string): Portfolio | null;
    list(): Portfolio[];
    create(input: { id: string; name: string; description: string; createdBy?: string | null }): Portfolio;
    update(id: string, patch: { name?: string; description?: string; updatedBy?: string | null }): Portfolio;
    delete(id: string): boolean;
    projects(id: string): PortfolioProjectRow[];
    projectExists(project: string): boolean;
    projectPortfolio(project: string): string | null;
    setProjectPortfolio(project: string, portfolioId: string): void;
}

export interface PortfolioServiceDeps {
    portfolios: PortfolioRepository;
    access: { visibleProjects(user: AccessUser): string[] };
    goals: {
        create: (input: import('./goal').NewGoal, actor?: string) => Goal;
        update: (id: number, patch: import('./goal').GoalPatch, actor?: string) => Goal;
        delete: (id: number) => boolean;
        mission: (portfolioId?: string) => Goal | null;
        list: (filter?: import('./goal').GoalFilter) => Goal[];
        tree: (visibleProjects?: string[], portfolioId?: string) => GoalNode[];
    };
    issues: {
        list(filter?: import('./issue').IssueFilter): Issue[];
        counts(project: string): Record<IssueStatus, number>;
    };
    agents: { list(project: string): Agent[] };
    runs: { list(filter?: { projects?: string[]; limit?: number }): Run[] };
    activity: { list(filter?: { projects?: string[]; limit?: number }): Activity[] };
    cost: { totals(filter?: import('./cost').CostFilter): import('./cost').CostTotals };
    budget: { status(now?: Date | number): BudgetStatus[] };
    /** Diagnose the visible projects for problems (the server injects this). */
    problems?: (projects: string[]) => Problem[];
}

export interface PortfolioService {
    list(user: AccessUser): PortfolioSummary[];
    require(id: string): Portfolio;
    create(user: AccessUser, input: NewPortfolio, actor?: string): Portfolio;
    update(user: AccessUser, id: string, patch: PortfolioPatch, actor?: string): Portfolio;
    remove(user: AccessUser, id: string): boolean;
    assignProject(user: AccessUser, id: string, project: string): Portfolio;
    unassignProject(user: AccessUser, id: string, project: string): Portfolio;
    setProjects(user: AccessUser, id: string, projects: string[]): Portfolio;
    detail(user: AccessUser, id: string, now?: Date | number): PortfolioDetail;
    board(user: AccessUser, id: string, filter?: PortfolioBoardFilter): PortfolioBoard;
}
