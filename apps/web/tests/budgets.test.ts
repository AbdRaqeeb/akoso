import { describe, expect, test } from 'bun:test';
import {
    BUDGET_SCOPE_LABEL,
    BUDGET_STATE_LABEL,
    budgetBarClass,
    budgetBarPercent,
    budgetLabel,
    budgetPercentText,
    budgetStateTone,
} from '../src/lib/budgets';
import { canProject } from '../src/lib/permissions';
import {
    problemActionPermission,
    problemIssuePath,
    problemTaskLabel,
    visibleProblemActions,
} from '../src/lib/problems';
import type { ProblemAction } from '../src/lib/types';

describe('web budget helpers', () => {
    test('labels, bar width clamping and state tone/class', () => {
        expect(BUDGET_SCOPE_LABEL).toEqual({ agent: 'Agent', project: 'Project', portfolio: 'Portfolio' });
        expect(BUDGET_STATE_LABEL).toEqual({
            ok: 'On track',
            warning: 'Warning',
            exceeded: 'Exceeded',
            overridden: 'Overridden',
        });
        expect(budgetLabel({ scope: 'project', target: 'alpha' })).toBe('Project · alpha');
        expect(budgetLabel({ scope: 'agent', target: 'scout' })).toBe('Agent · scout');
        expect(budgetBarPercent(-5)).toBe(0);
        expect(budgetBarPercent(85.6)).toBe(86);
        expect(budgetBarPercent(140)).toBe(100);
        expect(budgetBarPercent(Number.NaN)).toBe(0);
        expect(budgetPercentText(80)).toBe('80%');
        expect(budgetPercentText(85.71)).toBe('85.7%');
        expect(budgetPercentText(Number.NaN)).toBe('0%');
        expect(budgetStateTone('ok')).toBe('done');
        expect(budgetStateTone('warning')).toBe('wait');
        expect(budgetStateTone('exceeded')).toBe('bad');
        expect(budgetStateTone('overridden')).toBe('merge');
        expect(budgetBarClass('ok')).toBe('bg-done');
        expect(budgetBarClass('warning')).toBe('bg-wait');
        expect(budgetBarClass('exceeded')).toBe('bg-bad');
        expect(budgetBarClass('overridden')).toBe('bg-merge');
    });

    test('budget problems require settings to act and hide issue links', () => {
        const actions: ProblemAction[] = ['raise-cap', 'override-once'];
        expect(problemActionPermission('raise-cap')).toBe('settings');
        expect(problemActionPermission('override-once')).toBe('settings');
        expect(visibleProblemActions({ actions }, (action) => canProject('viewer', action))).toEqual([]);
        expect(visibleProblemActions({ actions }, (action) => canProject('member', action))).toEqual([]);
        expect(visibleProblemActions({ actions }, (action) => canProject('owner', action))).toEqual(actions);
        const budget = { scope: 'project' as const, target: 'alpha' };
        expect(
            problemTaskLabel({
                task: '__budget__',
                kind: 'budget',
                budget: {
                    budgetId: 1,
                    scope: 'project',
                    target: 'alpha',
                    period: '2026-12',
                    spendUsd: 10,
                    capUsd: 10,
                    percent: 100,
                    state: 'exceeded',
                },
            })
        ).toBe('project · alpha');
        expect(problemIssuePath({ project: 'alpha', task: '__budget__', kind: 'budget' })).toBeNull();
        expect(budget.target).toBe('alpha');
    });
});
