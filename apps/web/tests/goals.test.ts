import { describe, expect, test } from 'bun:test';
import { draftCountForGoal, flattenGoalTree, goalProjectNames, linkableGoals, progressLabel } from '../src/lib/goals';
import type { GoalNode } from '../src/lib/types';

const goal = (id: number, project: string | null, children: GoalNode[] = []): GoalNode => ({
    id,
    project,
    parentId: project === null ? null : 1,
    title: `Goal ${id}`,
    body: '',
    status: 'active',
    ownerAgent: null,
    createdBy: null,
    updatedBy: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    progress: { done: 0, total: 0, percent: 0 },
    children,
});

describe('web goal helpers', () => {
    const nested = goal(3, 'alpha');
    const alpha = goal(2, 'alpha', [nested]);
    const beta = goal(4, 'beta');
    const mission = goal(1, null, [alpha, beta]);
    const tree = [mission];

    test('flattens depth-first and collects project names', () => {
        expect(flattenGoalTree(tree).map((g) => g.id)).toEqual([1, 2, 3, 4]);
        expect(goalProjectNames(tree)).toEqual(['alpha', 'beta']);
        expect(goalProjectNames([])).toEqual([]);
    });

    test('linkable goals include the mission and only the issue project goals', () => {
        expect(linkableGoals(tree, 'alpha').map((g) => g.id)).toEqual([1, 2, 3]);
        expect(linkableGoals(tree, 'beta').map((g) => g.id)).toEqual([1, 4]);
        expect(linkableGoals(tree, 'ghost').map((g) => g.id)).toEqual([1]);
    });

    test('formats progress as done/total and percent', () => {
        expect(progressLabel({ done: 0, total: 0, percent: 0 })).toBe('0/0 · 0%');
        expect(progressLabel({ done: 2, total: 3, percent: 67 })).toBe('2/3 · 67%');
    });
});

test('counts draft backlog issues linked to a goal', () => {
    const base = { project: 'alpha', id: 1 } as const;
    const issues = [
        { ...base, goalId: 2, status: 'backlog', labels: ['draft', 'feature'] },
        { ...base, id: 2, goalId: 2, status: 'todo', labels: ['draft'] },
        { ...base, id: 3, goalId: 2, status: 'backlog', labels: ['bug'] },
        { ...base, id: 4, goalId: 3, status: 'backlog', labels: ['draft'] },
    ] as Parameters<typeof draftCountForGoal>[0];
    expect(draftCountForGoal(issues, 2)).toBe(1);
    expect(draftCountForGoal(issues, 3)).toBe(1);
    expect(draftCountForGoal(issues, 9)).toBe(0);
    expect(draftCountForGoal([], 2)).toBe(0);
});
