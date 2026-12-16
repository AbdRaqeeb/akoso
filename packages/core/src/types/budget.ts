/** Budgets (T25): monthly USD caps for an agent, a project or a portfolio. */

import type { ActivityRepository } from './activity';
import type { Approval, ApprovalRepository } from './approval';
import type { CostRepository } from './cost';
import type { EventBus } from './events';
import type { PortfolioRepository } from './portfolio';

export const BUDGET_SCOPES = ['agent', 'project', 'portfolio'] as const;
export type BudgetScope = (typeof BUDGET_SCOPES)[number];

/** Built-in portfolio id / legacy target kept for older budget rows. */
export const DEFAULT_PORTFOLIO = 'default';
export const BUDGET_WARNING_PERCENT = 80;

export interface Budget {
    id: number;
    scope: BudgetScope;
    /** Agent name, project name, or portfolio key. */
    target: string;
    monthlyCapUsd: number;
    enabled: boolean;
    /** UTC month `YYYY-MM` when the 80% / 100% notices were last recorded. */
    warnedPeriod: string | null;
    exceededPeriod: string | null;
    createdBy: string | null;
    updatedBy: string | null;
    createdAt: string;
    updatedAt: string;
}

export interface NewBudget {
    scope: BudgetScope;
    target: string;
    monthlyCapUsd: number;
    enabled?: boolean;
    createdBy?: string | null;
}

export interface BudgetPatch {
    monthlyCapUsd?: number;
    enabled?: boolean;
}

export interface BudgetFilter {
    scope?: BudgetScope;
}

export type BudgetState = 'ok' | 'warning' | 'exceeded' | 'overridden';

export interface BudgetStatus extends Budget {
    /** UTC month the spend is counted for (`YYYY-MM`). */
    period: string;
    spendUsd: number;
    capUsd: number;
    percent: number;
    remainingUsd: number;
    tokensTotal: number;
    state: BudgetState;
    /** An approved budget approval covers this scope/target/period. */
    overridden: boolean;
    approvalId: number | null;
}

export interface BudgetEvaluation {
    period: string;
    warnings: BudgetStatus[];
    exceeded: BudgetStatus[];
}

export interface BudgetStore {
    DB: import('@akoso/db').Database;
}

export interface BudgetRepository {
    create(input: NewBudget): Budget;
    get(id: number): Budget | null;
    require(id: number): Budget;
    getByScopeTarget(scope: BudgetScope, target: string): Budget | null;
    list(filter?: BudgetFilter): Budget[];
    update(id: number, patch: BudgetPatch & { updatedBy?: string | null }): Budget;
    remove(id: number): boolean;
    markWarned(id: number, period: string): void;
    markExceeded(id: number, period: string): void;
}

export interface BudgetServiceDeps {
    budgets: BudgetRepository;
    cost: Pick<CostRepository, 'totals'>;
    /** Resolves portfolio names/slugs to ids and their projects for portfolio spend. */
    portfolios?: Pick<PortfolioRepository, 'findByTarget' | 'projects'>;
    approvals?: ApprovalRepository;
    activity?: ActivityRepository;
    bus?: EventBus;
}

export interface BudgetService {
    list(filter?: BudgetFilter): Budget[];
    get(id: number): Budget | null;
    require(id: number): Budget;
    getByScopeTarget(scope: BudgetScope, target: string): Budget | null;
    /** Create a budget or update the cap of the one with the same scope and target. */
    set(input: NewBudget, actor?: string | null): Budget;
    update(id: number, patch: BudgetPatch, actor?: string | null): Budget;
    remove(id: number): boolean;
    /** Current-month spend, cap, percent and state for every budget. */
    status(now?: Date | number): BudgetStatus[];
    /** Record at most one 80% warning and one 100% notice per budget per UTC month. */
    evaluate(now?: Date | number): BudgetEvaluation;
    /** True when an enabled cap is reached and no approved override covers the period. */
    isOverBudget(scope: BudgetScope, target: string, now?: Date | number): boolean;
    /** Create (or reuse) a pending `budget` approval to override the cap this month. */
    requestOverride(budgetId: number, requestedBy?: string | null, now?: Date | number): Approval;
}
