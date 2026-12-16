import { describe, expect, test } from 'bun:test';
import {
    flattenSearchHits,
    searchDestinationPath,
    searchGroups,
    searchHitDestination,
    searchHitPath,
    searchHitSnippet,
    searchHitTitle,
    searchResultCount,
} from '../src/lib/search';
import type { SearchHit, SearchResults } from '../src/lib/types';

const hit = (kind: SearchHit['kind'], overrides: Partial<SearchHit> = {}): SearchHit => ({
    kind,
    id: 1,
    project: 'alpha',
    title: `Title ${kind}`,
    snippet: 'snippet',
    timestamp: '2026-12-16T10:00:00Z',
    ...overrides,
});

const results: SearchResults = {
    issues: [hit('issues', { issueKey: 'T-1', status: 'todo' })],
    runs: [hit('runs', { runId: 4, task: 'T-1', status: 'building' })],
    comments: [hit('comments', { commentId: 7, issueKey: 'T-2', author: 'alice' })],
    agents: [hit('agents', { agentName: 'builder', role: 'builder' })],
};

describe('web search helpers', () => {
    test('groups non-empty results in display order and flattens for keyboard selection', () => {
        const groups = searchGroups(results);
        expect(groups.map((group) => group.kind)).toEqual(['issues', 'runs', 'comments', 'agents']);
        expect(groups.map((group) => group.label)).toEqual(['Issues', 'Runs', 'Comments', 'Agents']);
        expect(flattenSearchHits(groups).map((item) => item.kind)).toEqual(['issues', 'runs', 'comments', 'agents']);
        expect(searchResultCount(results)).toBe(4);
        expect(searchGroups({ issues: [], runs: [], comments: [], agents: [] })).toEqual([]);
        expect(searchResultCount(undefined)).toBe(0);
        expect(searchGroups({ ...results, runs: [], agents: [] }).map((group) => group.kind)).toEqual([
            'issues',
            'comments',
        ]);
    });

    test('maps hits to board cards, project runs and agents tabs', () => {
        expect(searchHitDestination(hit('issues', { issueKey: 'T-1' }))).toEqual({
            kind: 'board',
            project: 'alpha',
            issue: 'T-1',
        });
        expect(searchHitDestination(hit('comments', { issueKey: 'T-2' }))).toEqual({
            kind: 'board',
            project: 'alpha',
            issue: 'T-2',
        });
        expect(searchHitDestination(hit('runs', { project: 'beta', runId: 4 }))).toEqual({
            kind: 'project',
            project: 'beta',
            tab: 'runs',
        });
        expect(searchHitDestination(hit('agents', { agentName: 'builder' }))).toEqual({
            kind: 'project',
            project: 'alpha',
            tab: 'agents',
        });
        expect(searchHitPath(hit('issues', { issueKey: 'T-1' }))).toBe('/?project=alpha&issue=T-1');
        expect(searchHitPath(hit('runs', { project: 'my app' }))).toBe('/projects/my%20app?tab=runs');
        expect(searchDestinationPath({ kind: 'project', project: 'alpha', tab: 'agents' })).toBe(
            '/projects/alpha?tab=agents'
        );
    });

    test('renders run task key + title and hides empty snippets', () => {
        expect(searchHitTitle(hit('runs', { task: 'T-1', title: 'Deploy staging' }))).toBe('T-1 · Deploy staging');
        expect(searchHitTitle(hit('runs', { task: 'T-1', title: 'T-1' }))).toBe('T-1');
        expect(searchHitTitle(hit('runs', { task: '', title: '', agentName: 'lead' }))).toBe('run #1');
        expect(searchHitTitle(hit('issues', { issueKey: 'T-2', title: 'Fix login' }))).toBe('T-2 · Fix login');
        expect(searchHitSnippet(hit('runs', { snippet: '  summary text  ' }))).toBe('summary text');
        expect(searchHitSnippet(hit('runs', { snippet: '' }))).toBe('');
    });
});
