import type { Database, IssueStatus } from '@alakoso/db';

export const OPEN_STATUSES: readonly IssueStatus[] = ['backlog', 'todo', 'in_progress', 'in_review', 'blocked'];
export const CLOSED_STATUSES: readonly IssueStatus[] = ['done', 'cancelled'];
export const PRIORITY_LABELS = ['urgent', 'high', 'medium', 'low', 'none'] as const;

export interface Issue {
    id: number;
    project: string;
    key: string;
    title: string;
    body: string;
    acceptance: string[];
    status: IssueStatus;
    priority: number;
    assignee: string | null;
    parentKey: string | null;
    source: string;
    sourceRef: string | null;
    position: number;
    lockedBy: string | null;
    lockedAt: string | null;
    labels: string[];
    blockedBy: string[];
    createdAt: string;
    updatedAt: string;
    closedAt: string | null;
}

export interface Comment {
    id: number;
    author: string;
    authorKind: 'human' | 'agent' | 'system';
    body: string;
    runId: number | null;
    createdAt: string;
}

export interface NewIssue {
    project: string;
    key?: string;
    title: string;
    body?: string;
    acceptance?: string[];
    status?: IssueStatus;
    priority?: number;
    assignee?: string | null;
    parentKey?: string | null;
    labels?: string[];
    blockedBy?: string[];
    source?: string;
    sourceRef?: string | null;
    position?: number;
}

export type IssuePatch = Partial<
    Pick<
        NewIssue,
        | 'title'
        | 'body'
        | 'acceptance'
        | 'status'
        | 'priority'
        | 'assignee'
        | 'parentKey'
        | 'labels'
        | 'position'
        | 'sourceRef'
    >
>;

export interface IssueFilter {
    project?: string;
    status?: IssueStatus | IssueStatus[];
    assignee?: string;
    label?: string;
    text?: string;
    parentKey?: string;
    source?: string;
}

export interface IssueRepository {
    get(project: string, key: string): Issue | null;
    require(project: string, key: string): Issue;
    list(filter?: IssueFilter): Issue[];
    nextKey(project: string): string;
    create(input: NewIssue): Issue;
    update(project: string, key: string, patch: IssuePatch): Issue;
    setStatus(project: string, key: string, status: IssueStatus): Issue;
    delete(project: string, key: string): boolean;
    addBlocker(project: string, key: string, blockerKey: string): Issue;
    removeBlocker(project: string, key: string, blockerKey: string): Issue;
    openBlockers(project: string, key: string): string[];
    comment(
        project: string,
        key: string,
        input: { author: string; body: string; authorKind?: Comment['authorKind']; runId?: number | null }
    ): Comment;
    comments(project: string, key: string): Comment[];
    ready(project: string, opts?: { assignee?: string; isStale?: (owner: string | null) => boolean }): Issue[];
    checkout(project: string, key: string, owner: string, isStale?: (owner: string | null) => boolean): Issue | null;
    claimNext(
        project: string,
        owner: string,
        opts?: { assignee?: string; isStale?: (owner: string | null) => boolean }
    ): Issue | null;
    release(project: string, key: string, owner: string, status?: IssueStatus): Issue;
    counts(project: string): Record<IssueStatus, number>;
}

export type IssueStore = { DB: Database };

/** The issue service adds events on top of the repository; same surface. */
export type IssueService = IssueRepository;
