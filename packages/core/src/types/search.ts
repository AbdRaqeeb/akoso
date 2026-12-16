/** Full-text search (T34): query options and grouped hits across visible projects. */

export const SEARCH_KINDS = ['issues', 'runs', 'comments', 'agents'] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];

export interface SearchHit {
    kind: SearchKind;
    id: number;
    project: string;
    title: string;
    snippet: string;
    timestamp: string | null;
    /** Issues and comments: the issue key for board/card navigation. */
    issueKey?: string;
    /** Runs: the task key (may be empty for heartbeat runs). */
    task?: string;
    /** Runs: the run id for run navigation. */
    runId?: number;
    /** Comments: the comment id. */
    commentId?: number;
    /** Agents: the agent name within its project. */
    agentName?: string;
    status?: string;
    author?: string;
    role?: string;
    runner?: string;
    model?: string;
}

export interface SearchResults {
    issues: SearchHit[];
    runs: SearchHit[];
    comments: SearchHit[];
    agents: SearchHit[];
}

export interface SearchOptions {
    /** Restrict hits to these projects (the caller's visible projects). */
    projects: string[];
    /** Maximum hits per group; defaults to 5. */
    limit?: number;
    /** Restrict search to these groups; all groups when omitted. */
    kinds?: readonly SearchKind[];
}

export interface SearchRepository {
    search(query: string, options: SearchOptions): SearchResults;
}

export interface SearchService {
    search(query: string, options: SearchOptions): SearchResults;
}
