/**
 * Goals: the mission (a project-less goal) and the project goals that hang
 * under it. Issue progress counts linked issues, excluding cancelled ones.
 */

export const GOAL_STATUSES = ['active', 'paused', 'done', 'cancelled'] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];

export interface Goal {
    id: number;
    /** null for a mission (one per portfolio); otherwise the project name. */
    project: string | null;
    /** Set on mission rows: the portfolio whose mission this is (null for project goals). */
    portfolioId: string | null;
    parentId: number | null;
    title: string;
    body: string;
    status: GoalStatus;
    ownerAgent: string | null;
    createdBy: string | null;
    updatedBy: string | null;
    createdAt: string;
    updatedAt: string;
}

export interface NewGoal {
    project?: string | null;
    /** Portfolio for a project-less mission; defaults to the portfolio of the project or 'default'. */
    portfolioId?: string | null;
    parentId?: number | null;
    title: string;
    body?: string;
    status?: GoalStatus;
    ownerAgent?: string | null;
    createdBy?: string | null;
}

export interface GoalPatch {
    title?: string;
    body?: string;
    status?: GoalStatus;
    parentId?: number | null;
    ownerAgent?: string | null;
}

export interface GoalFilter {
    project?: string | null;
    portfolioId?: string | null;
    parentId?: number | null;
    status?: GoalStatus;
    /**
     * Only goals whose project is in the list, plus the mission (project null).
     * An empty list still includes the mission.
     */
    visibleProjects?: string[];
}

/** done/total issues linked to a goal (cancelled issues are excluded). */
export interface GoalProgress {
    done: number;
    total: number;
    percent: number;
}

export interface GoalNode extends Goal {
    /** Aggregate progress for this goal plus all its visible descendants. */
    progress: GoalProgress;
    children: GoalNode[];
}

/** One goal with its chain, linked issues and progress (for show/detail views). */
export interface GoalDetail extends Goal {
    progress: GoalProgress;
    chain: Goal[];
    issues: import('./issue').Issue[];
}

export interface GoalRepository {
    get(id: number): Goal | null;
    require(id: number): Goal;
    list(filter?: GoalFilter): Goal[];
    create(input: NewGoal, actor?: string): Goal;
    update(id: number, patch: GoalPatch, actor?: string): Goal;
    delete(id: number): boolean;
    /** Counts per goal id over all projects (the service filters visibility). */
    issueCounts(): GoalCountRow[];
}

export interface GoalCountRow {
    goalId: number;
    project: string;
    status: string;
    count: number;
}

export type GoalStore = { DB: import('@akoso/db').Database };

/**
 * Goal service: validates the mission/parent rules, builds the tree with
 * progress, resolves the goal chain for briefs and links issues to goals.
 */
export interface GoalService {
    create(input: NewGoal, actor?: string): Goal;
    get(id: number): Goal | null;
    require(id: number): Goal;
    list(filter?: GoalFilter): Goal[];
    /** Roots of the goal tree (portfolio missions first when present), visible projects only. */
    tree(visibleProjects?: string[], portfolioId?: string): GoalNode[];
    detail(id: number, visibleProjects?: string[]): GoalDetail;
    update(id: number, patch: GoalPatch, actor?: string): Goal;
    delete(id: number): boolean;
    /** Mission (if any) down to the issue's goal; empty when there are no goals. */
    goalChain(issue: Pick<import('./issue').Issue, 'goalId'> & { project?: string | null }): Goal[];
    linkIssue(project: string, issueKey: string, goalId: number, actor?: string): import('./issue').Issue;
    unlinkIssue(project: string, issueKey: string, actor?: string): import('./issue').Issue;
    /** Mission of a portfolio (default portfolio when omitted). */
    mission(portfolioId?: string): Goal | null;
}
