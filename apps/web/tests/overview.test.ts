import { describe, expect, test } from 'bun:test';
import { latestRunsPerTask, overviewRunGroups, runningCount, runningProjects } from '../src/lib/overview';
import type { Run } from '../src/lib/types';

const run = (id: number, state: string, overrides: Partial<Run> = {}): Run => ({
    id,
    project: 'alpha',
    task: 'T-1',
    kind: 'task',
    agent: null,
    issueId: null,
    state,
    step: null,
    branch: null,
    worktree: null,
    artifactDir: null,
    costUsd: 0,
    data: {},
    startedAt: '2026-12-16T10:00:00Z',
    updatedAt: '2026-12-16T10:00:00Z',
    finishedAt: null,
    ...overrides,
});

describe('overview run helpers', () => {
    test('running excludes passed/built runs; passed waits ready to merge', () => {
        const runs = [
            run(6, 'building', { task: 'T-1' }),
            run(5, 'passed', { task: 'T-2', project: 'beta' }),
            run(4, 'built', { task: 'T-3' }),
            run(3, 'merging', { task: 'T-4' }),
            run(2, 'merged', { task: 'T-1' }),
        ];
        const groups = overviewRunGroups(runs);
        expect(groups.running.map((item) => item.id)).toEqual([6, 3]);
        expect(groups.readyToMerge.map((item) => item.id)).toEqual([5]);
        expect(groups.waitingForVerifier.map((item) => item.id)).toEqual([4]);
        expect(groups.running.every((item) => item.state !== 'passed' && item.state !== 'built')).toBe(true);
        expect(runningCount(runs)).toBe(2);
        expect(runningCount(undefined)).toBe(0);
        expect([...runningProjects(runs)].sort()).toEqual(['alpha']);
    });

    test('keeps only the latest run for each project/task', () => {
        const runs = [
            run(9, 'building', { task: 'T-1' }),
            run(8, 'merged', { task: 'T-1' }),
            run(7, 'building', { task: 'T-2' }),
            run(6, 'building', { task: 'T-1', project: 'beta' }),
        ];
        expect(latestRunsPerTask(runs).map((item) => item.id)).toEqual([9, 7, 6]);
    });
});
