/**
 * Budget service (T25): monthly spend per scope (agent, project, portfolio),
 * threshold evaluation with idempotent 80%/100% notices and budget events,
 * blocking checks for the scheduler/heartbeat, and override approvals.
 */

import type { Database } from '@akoso/db';
import { appError } from '@akoso/shared';
import { newActivityRepository } from '../repositories/activity';
import { newApprovalRepository } from '../repositories/approval';
import { newBudgetRepository } from '../repositories/budget';
import { newCostRepository } from '../repositories/cost';
import { newPortfolioRepository } from '../repositories/portfolio';
import type { Approval, ApprovalRepository } from '../types/approval';
import {
    BUDGET_SCOPES,
    BUDGET_WARNING_PERCENT,
    type Budget,
    type BudgetEvaluation,
    type BudgetFilter,
    type BudgetPatch,
    type BudgetScope,
    type BudgetService,
    type BudgetServiceDeps,
    type BudgetState,
    type BudgetStatus,
    type NewBudget,
} from '../types/budget';
import type { EventBus } from '../types/events';
import { newApprovalService } from './approval';

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/** UTC month `YYYY-MM` for a point in time. */
export function budgetPeriod(now: Date | number = Date.now()): string {
    const date = new Date(now);
    if (Number.isNaN(date.getTime())) throw appError('budget/invalid', 'invalid budget time');
    return date.toISOString().slice(0, 7);
}

/** Inclusive UTC date bounds (`from`/`to`) for a `YYYY-MM` period. */
export function budgetPeriodRange(period: string): { from: string; to: string } {
    const match = /^(\d{4})-(\d{2})$/.exec(period);
    if (!match) throw appError('budget/invalid', `invalid budget period: ${period}`);
    const year = Number(match[1]);
    const month = Number(match[2]);
    if (month < 1 || month > 12) throw appError('budget/invalid', `invalid budget period: ${period}`);
    const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return { from: `${period}-01`, to: `${period}-${String(days).padStart(2, '0')}` };
}

function assertScope(value: string): BudgetScope {
    if (!(BUDGET_SCOPES as readonly string[]).includes(value)) {
        throw appError('budget/invalid', `scope must be one of: ${BUDGET_SCOPES.join(', ')}`);
    }
    return value as BudgetScope;
}

function cleanTarget(value: string, scope: BudgetScope): string {
    const target = value.trim();
    if (!target) throw appError('budget/invalid', `a ${scope} budget needs a target`);
    return target;
}

function cleanCap(value: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        throw appError('budget/invalid', 'monthlyCapUsd must be a positive number');
    }
    return Number(value.toFixed(6));
}

function subjectFor(scope: BudgetScope, target: string): string {
    return `budget:${scope}:${target}`;
}

export function newBudgetService(deps: BudgetServiceDeps): BudgetService {
    const budgets = deps.budgets;
    const cost = deps.cost;
    const portfolios = deps.portfolios;
    const approvals = deps.approvals;
    const activity = deps.activity;
    const bus = deps.bus;
    const approvalService = approvals ? newApprovalService({ approvals, bus }) : null;

    function list(filter?: BudgetFilter): Budget[] {
        return budgets.list(filter);
    }

    function get(id: number): Budget | null {
        return budgets.get(id);
    }

    function require(id: number): Budget {
        return budgets.require(id);
    }

    function canonicalTarget(scope: BudgetScope, target: string): string {
        if (scope !== 'portfolio' || !portfolios) return target;
        const found = portfolios.findByTarget(target);
        return found?.id ?? target;
    }

    function getByScopeTarget(scope: BudgetScope, target: string): Budget | null {
        const found = budgets.getByScopeTarget(scope, target.trim());
        if (found || scope !== 'portfolio' || !portfolios) return found;
        const canonical = canonicalTarget(scope, target.trim());
        return canonical === target.trim() ? null : budgets.getByScopeTarget(scope, canonical);
    }

    function set(input: NewBudget, actor?: string | null): Budget {
        const scope = assertScope(input.scope);
        const target = canonicalTarget(scope, cleanTarget(input.target, scope));
        const monthlyCapUsd = cleanCap(input.monthlyCapUsd);
        const existing = budgets.getByScopeTarget(scope, target);
        if (existing) {
            return budgets.update(existing.id, {
                monthlyCapUsd,
                ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
                updatedBy: actor ?? input.createdBy ?? null,
            });
        }
        return budgets.create({
            scope,
            target,
            monthlyCapUsd,
            enabled: input.enabled !== false,
            createdBy: actor ?? input.createdBy ?? null,
        });
    }

    function update(id: number, patch: BudgetPatch, actor?: string | null): Budget {
        budgets.require(id);
        const next: BudgetPatch & { updatedBy?: string | null } = { updatedBy: actor ?? null };
        if (patch.monthlyCapUsd !== undefined) next.monthlyCapUsd = cleanCap(patch.monthlyCapUsd);
        if (patch.enabled !== undefined) next.enabled = patch.enabled;
        return budgets.update(id, next);
    }

    function approvedOverride(budget: Budget, period: string): Approval | null {
        if (!approvals) return null;
        const subject = subjectFor(budget.scope, budget.target);
        const matches = approvals.list({ kind: 'budget', status: 'approved', subject, limit: 100 });
        for (const approval of matches) {
            const payload = approval.payload;
            if (!isRecord(payload)) continue;
            if (payload.period !== period) continue;
            if (payload.budgetScope !== undefined && payload.budgetScope !== budget.scope) continue;
            if (payload.budgetTarget !== undefined && payload.budgetTarget !== budget.target) continue;
            if (payload.budgetId !== undefined && Number(payload.budgetId) !== budget.id) continue;
            return approval;
        }
        return null;
    }

    function computeStatus(budget: Budget, period: string): BudgetStatus {
        const range = budgetPeriodRange(period);
        let totals: ReturnType<typeof cost.totals>;
        if (budget.scope === 'project') {
            totals = cost.totals({ project: budget.target, ...range });
        } else if (budget.scope === 'agent') {
            totals = cost.totals({ agent: budget.target, ...range });
        } else if (portfolios) {
            const portfolio = portfolios.findByTarget(budget.target);
            const projects = portfolio ? portfolios.projects(portfolio.id).map((row) => row.name) : [];
            totals = cost.totals({ projects, ...range });
        } else {
            totals = cost.totals(range);
        }
        const spendUsd = Number(totals.costUsd.toFixed(6));
        const capUsd = budget.monthlyCapUsd;
        const ratio = capUsd > 0 ? spendUsd / capUsd : 0;
        const approval = approvedOverride(budget, period);
        let state: BudgetState = 'ok';
        if (ratio >= 1 && approval) state = 'overridden';
        else if (ratio >= 1) state = 'exceeded';
        else if (ratio * 100 >= BUDGET_WARNING_PERCENT) state = 'warning';
        return {
            ...budget,
            period,
            spendUsd,
            capUsd,
            percent: Math.round(ratio * 10000) / 100,
            remainingUsd: Math.max(0, Number((capUsd - spendUsd).toFixed(6))),
            tokensTotal: totals.tokensTotal,
            state,
            overridden: approval !== null,
            approvalId: approval?.id ?? null,
        };
    }

    function status(now: Date | number = Date.now()): BudgetStatus[] {
        const period = budgetPeriod(now);
        return budgets.list().map((budget) => computeStatus(budget, period));
    }

    function activityFor(status: BudgetStatus, kind: 'budget.warning' | 'budget.exceeded'): void {
        const label =
            status.scope === 'project'
                ? `project ${status.target}`
                : status.scope === 'agent'
                  ? `agent ${status.target}`
                  : `portfolio ${status.target}`;
        const message =
            kind === 'budget.warning'
                ? `${label} reached ${status.percent}% of its $${status.capUsd.toFixed(2)} monthly budget ($${status.spendUsd.toFixed(2)} in ${status.period})`
                : `${label} reached its $${status.capUsd.toFixed(2)} monthly budget ($${status.spendUsd.toFixed(2)} in ${status.period}); new work is paused`;
        activity?.create({
            project: status.scope === 'project' ? status.target : null,
            task: null,
            actor: null,
            kind,
            message,
            data: {
                budgetId: status.id,
                scope: status.scope,
                target: status.target,
                period: status.period,
                spendUsd: status.spendUsd,
                capUsd: status.capUsd,
                percent: status.percent,
            },
        });
    }

    function emitFor(status: BudgetStatus, type: 'budget.warning' | 'budget.exceeded'): void {
        void bus?.emit({
            type,
            budgetId: status.id,
            scope: status.scope,
            target: status.target,
            ...(status.scope === 'project' ? { project: status.target } : {}),
            period: status.period,
            spendUsd: status.spendUsd,
            capUsd: status.capUsd,
            percent: status.percent,
        });
    }

    function evaluate(now: Date | number = Date.now()): BudgetEvaluation {
        const period = budgetPeriod(now);
        const warnings: BudgetStatus[] = [];
        const exceeded: BudgetStatus[] = [];
        for (const budget of budgets.list()) {
            if (!budget.enabled) continue;
            let current = computeStatus(budget, period);
            const ratio = current.capUsd > 0 ? current.spendUsd / current.capUsd : 0;
            let warned = budget.warnedPeriod === period;
            let noticed = budget.exceededPeriod === period;
            if (ratio * 100 >= BUDGET_WARNING_PERCENT && !warned) {
                activityFor(current, 'budget.warning');
                emitFor(current, 'budget.warning');
                budgets.markWarned(budget.id, period);
                warned = true;
                warnings.push(current);
                current = { ...current, warnedPeriod: period };
            }
            if (ratio >= 1 && !noticed && !current.overridden) {
                activityFor(current, 'budget.exceeded');
                emitFor(current, 'budget.exceeded');
                budgets.markExceeded(budget.id, period);
                noticed = true;
                exceeded.push(current);
                current = { ...current, exceededPeriod: period };
            }
        }
        return { period, warnings, exceeded };
    }

    function isOverBudget(scope: BudgetScope, target: string, now: Date | number = Date.now()): boolean {
        const checkedScope = assertScope(scope);
        const budget = getByScopeTarget(checkedScope, canonicalTarget(checkedScope, target.trim()));
        if (!budget || !budget.enabled) return false;
        const current = computeStatus(budget, budgetPeriod(now));
        return current.state === 'exceeded';
    }

    function requestOverride(budgetId: number, requestedBy?: string | null, now: Date | number = Date.now()): Approval {
        const budget = budgets.require(budgetId);
        if (!approvals || !approvalService) {
            throw appError('budget/invalid', 'approvals are not available to override a budget');
        }
        const period = budgetPeriod(now);
        const subject = subjectFor(budget.scope, budget.target);
        const existing = approvals.list({ kind: 'budget', status: 'pending', subject, limit: 100 }).find((approval) => {
            const payload = approval.payload;
            if (!isRecord(payload)) return false;
            return (
                payload.period === period &&
                payload.budgetId === budget.id &&
                payload.budgetScope === budget.scope &&
                payload.budgetTarget === budget.target
            );
        });
        if (existing) return existing;
        return approvalService.create({
            project: budget.scope === 'project' ? budget.target : null,
            kind: 'budget',
            subject,
            payload: {
                budgetId: budget.id,
                budgetScope: budget.scope,
                budgetTarget: budget.target,
                period,
            },
            requestedBy: requestedBy ?? null,
            note: `Override the ${budget.scope} budget for ${budget.target} in ${period}`,
        });
    }

    return {
        list,
        get,
        require,
        getByScopeTarget,
        set,
        update,
        remove: (id: number) => budgets.remove(id),
        status,
        evaluate,
        isOverBudget,
        requestOverride,
    };
}

/** Build a budget service directly from a database handle (CLI, scheduler, diagnosis, tests). */
export function newBudgetServiceFromDb({ DB, bus }: { DB: Database; bus?: EventBus }) {
    return newBudgetService({
        budgets: newBudgetRepository({ DB }),
        cost: newCostRepository({ DB }),
        portfolios: newPortfolioRepository({ DB }),
        approvals: newApprovalRepository({ DB }),
        activity: newActivityRepository({ DB }),
        bus,
    });
}
