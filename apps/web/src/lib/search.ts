/** Pure helpers for the Cmd-K palette: grouped hits and destination paths. */

import type { SearchHit, SearchKind, SearchResults } from './types';

export const SEARCH_GROUP_ORDER: readonly SearchKind[] = ['issues', 'runs', 'comments', 'agents'];

export const SEARCH_GROUP_LABEL: Record<SearchKind, string> = {
    issues: 'Issues',
    runs: 'Runs',
    comments: 'Comments',
    agents: 'Agents',
};

export interface SearchGroup {
    kind: SearchKind;
    label: string;
    hits: SearchHit[];
}

/** Non-empty groups in display order. */
export function searchGroups(results: SearchResults | undefined): SearchGroup[] {
    if (!results) return [];
    const groups: SearchGroup[] = [];
    for (const kind of SEARCH_GROUP_ORDER) {
        const hits = results[kind] ?? [];
        if (hits.length > 0) groups.push({ kind, label: SEARCH_GROUP_LABEL[kind], hits });
    }
    return groups;
}

/** Flatten groups into the keyboard selection order. */
export function flattenSearchHits(groups: SearchGroup[]): SearchHit[] {
    return groups.flatMap((group) => group.hits);
}

export function searchResultCount(results: SearchResults | undefined): number {
    if (!results) return 0;
    return SEARCH_GROUP_ORDER.reduce((sum, kind) => sum + (results[kind]?.length ?? 0), 0);
}

export type SearchDestination =
    { kind: 'board'; project: string; issue?: string } | { kind: 'project'; project: string; tab: 'runs' | 'agents' };

/** Where a palette hit navigates in the dashboard. */
export function searchHitDestination(hit: SearchHit): SearchDestination {
    if (hit.kind === 'issues') {
        return { kind: 'board', project: hit.project, ...(hit.issueKey ? { issue: hit.issueKey } : {}) };
    }
    if (hit.kind === 'comments') {
        return { kind: 'board', project: hit.project, ...(hit.issueKey ? { issue: hit.issueKey } : {}) };
    }
    if (hit.kind === 'runs') return { kind: 'project', project: hit.project, tab: 'runs' };
    return { kind: 'project', project: hit.project, tab: 'agents' };
}

export function searchDestinationPath(destination: SearchDestination): string {
    if (destination.kind === 'board') {
        const params = new URLSearchParams({ project: destination.project });
        if (destination.issue) params.set('issue', destination.issue);
        return `/?${params.toString()}`;
    }
    return `/projects/${encodeURIComponent(destination.project)}?tab=${destination.tab}`;
}

export function searchHitPath(hit: SearchHit): string {
    return searchDestinationPath(searchHitDestination(hit));
}
