/** Pure helpers for budget bars, badges and labels on the costs page and inbox. */

import type { Tone } from '../components/ui';
import type { BudgetScope, BudgetState, BudgetStatus } from './types';

export const BUDGET_SCOPE_LABEL: Record<BudgetScope, string> = {
    agent: 'Agent',
    project: 'Project',
    portfolio: 'Portfolio',
};

export const BUDGET_STATE_LABEL: Record<BudgetState, string> = {
    ok: 'On track',
    warning: 'Warning',
    exceeded: 'Exceeded',
    overridden: 'Overridden',
};

export function budgetLabel(budget: Pick<BudgetStatus, 'scope' | 'target'>): string {
    return `${BUDGET_SCOPE_LABEL[budget.scope]} · ${budget.target}`;
}

/** Clamp a spend percentage to the 0–100 bar width. */
export function budgetBarPercent(percent: number): number {
    if (!Number.isFinite(percent) || percent <= 0) return 0;
    return Math.min(100, Math.round(percent));
}

export function budgetStateTone(state: BudgetState): Tone {
    if (state === 'exceeded') return 'bad';
    if (state === 'warning') return 'wait';
    if (state === 'overridden') return 'merge';
    return 'done';
}

/** Tailwind fill class for the usage bar. */
export function budgetBarClass(state: BudgetState): string {
    if (state === 'exceeded') return 'bg-bad';
    if (state === 'warning') return 'bg-wait';
    if (state === 'overridden') return 'bg-merge';
    return 'bg-done';
}

export function budgetPercentText(percent: number): string {
    if (!Number.isFinite(percent)) return '0%';
    const rounded = Math.round(percent * 10) / 10;
    return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}%`;
}
