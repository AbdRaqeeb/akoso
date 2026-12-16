import { describe, expect, test } from 'bun:test';
import {
    agentWorkLabel,
    flattenOrg,
    flattenPortfolioGoals,
    orgChartRoots,
    sortBoardIssues,
} from '../src/lib/portfolios';
import type { GoalNode, Issue, PortfolioOrgAgent } from '../src/lib/types';

function agent(overrides: Partial<PortfolioOrgAgent> & { project: string; name: string }): PortfolioOrgAgent {
    return {
        role: 'builder',
        runner: 'mock',
        model: '',
        manager: null,
        paused: false,
        heartbeatMin: 0,
        currentTask: null,
        assignedOpenIssues: 0,
        running: false,
        ...overrides,
    };
}

function issue(overrides: Partial<Issue> & { project: string; key: string }): Issue {
    return {
        id: 1,
        title: 'Task',
        body: '',
        acceptance: [],
        status: 'todo',
        priority: 2,
        assignee: null,
        parentKey: null,
        goalId: null,
        source: 'native',
        sourceRef: null,
        position: 0,
        lockedBy: null,
        lockedAt: null,
        labels: [],
        blockedBy: [],
        blockedReason: null,
        blockedAt: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        closedAt: null,
        ...overrides,
    };
}

describe('web portfolio helpers', () => {
    test('org chart nests managers within the same project first and survives unknown managers and cycles', () => {
        const roots = orgChartRoots([
            agent({ project: 'alpha', name: 'lead' }),
            agent({ project: 'alpha', name: 'builder', manager: 'lead' }),
            agent({ project: 'beta', name: 'builder', manager: 'lead' }),
            agent({ project: 'beta', name: 'reviewer', manager: 'builder' }),
            agent({ project: 'alpha', name: 'orphan', manager: 'missing' }),
            agent({ project: 'alpha', name: 'a', manager: 'b' }),
            agent({ project: 'alpha', name: 'b', manager: 'a' }),
        ]);
        const flat = flattenOrg(roots).map(({ node, depth }) => `${depth}:${node.agent.project}/${node.agent.name}`);
        expect(flat).toContain('0:alpha/lead');
        expect(flat).toContain('1:alpha/builder');
        expect(flat).toContain('1:beta/builder');
        expect(flat).toContain('2:beta/reviewer');
        expect(flat).toContain('0:alpha/orphan');
        expect(flat).toContain('0:alpha/a');
        expect(flat).toContain('0:alpha/b');
        expect(roots.map((root) => root.agent.name)).toContain('lead');
    });

    test('labels agent work and flattens goal trees and board issues', () => {
        expect(agentWorkLabel(agent({ project: 'p', name: 'a', currentTask: 'T-1' }))).toBe('Working on T-1');
        expect(agentWorkLabel(agent({ project: 'p', name: 'a', paused: true }))).toBe('Paused');
        expect(agentWorkLabel(agent({ project: 'p', name: 'a', assignedOpenIssues: 2 }))).toBe(
            '2 open assigned issues'
        );
        expect(agentWorkLabel(agent({ project: 'p', name: 'a' }))).toBe('Idle');

        const goal = {
            id: 1,
            project: null,
            parentId: null,
            title: 'Mission',
            body: '',
            status: 'active',
            ownerAgent: null,
            createdBy: null,
            updatedBy: null,
            createdAt: '',
            updatedAt: '',
            progress: { done: 0, total: 0, percent: 0 },
            children: [],
        } as GoalNode;
        goal.children.push({ ...goal, id: 2, title: 'Child', project: 'alpha', children: [] });
        expect(flattenPortfolioGoals([goal]).map((item) => `${item.depth}:${item.node.title}`)).toEqual([
            '0:Mission',
            '1:Child',
        ]);

        const sorted = sortBoardIssues([
            issue({ project: 'beta', key: 'T-1' }),
            issue({ project: 'alpha', key: 'T-2', position: 2 }),
            issue({ project: 'alpha', key: 'T-1', position: 1 }),
        ]);
        expect(sorted.map((item) => `${item.project}/${item.key}`)).toEqual(['alpha/T-1', 'alpha/T-2', 'beta/T-1']);
    });
});
