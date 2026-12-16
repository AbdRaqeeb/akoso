import type { Database, IssueStatus } from '@akoso/db';
import type { Comment, NewComment } from './comment';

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
    /** Goal linked from this issue (null when unlinked). */
    goalId: number | null;
    source: string;
    sourceRef: string | null;
    position: number;
    createdBy: string | null;
    updatedBy: string | null;
    lockedBy: string | null;
    lockedAt: string | null;
    labels: string[];
    blockedBy: string[];
    blockedReason: string | null;
    blockedAt: string | null;
    createdAt: string;
    updatedAt: string;
    closedAt: string | null;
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
    goalId?: number | null;
    labels?: string[];
    blockedBy?: string[];
    source?: string;
    sourceRef?: string | null;
    position?: number;
    createdBy?: string | null;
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
        | 'goalId'
        | 'labels'
        | 'position'
        | 'sourceRef'
    >
> & {
    blockedReason?: string | null;
    blockedAt?: string | null;
};

export interface IssueFilter {
    project?: string;
    /** Restrict to these projects (an empty list matches nothing). */
    projects?: string[];
    status?: IssueStatus | IssueStatus[];
    assignee?: string;
    label?: string;
    text?: string;
    parentKey?: string;
    goalId?: number | null;
    source?: string;
}

export interface IssueRepository {
    get(project: string, key: string): Issue | null;
    require(project: string, key: string): Issue;
    list(filter?: IssueFilter): Issue[];
    nextKey(project: string): string;
    create(input: NewIssue, actor?: string): Issue;
    update(project: string, key: string, patch: IssuePatch, actor?: string): Issue;
    setStatus(project: string, key: string, status: IssueStatus, actor?: string): Issue;
    delete(project: string, key: string): boolean;
    addBlocker(project: string, key: string, blockerKey: string, actor?: string): Issue;
    removeBlocker(project: string, key: string, blockerKey: string, actor?: string): Issue;
    openBlockers(project: string, key: string): string[];
    sourceStates(project: string, source: string): { key: string; state: string | null }[];
    setSourceState(project: string, key: string, state: string): void;
    ready(project: string, opts?: { assignee?: string; isStale?: (owner: string | null) => boolean }): Issue[];
    checkout(
        project: string,
        key: string,
        owner: string,
        isStale?: (owner: string | null) => boolean,
        actor?: string
    ): Issue | null;
    claimNext(
        project: string,
        owner: string,
        opts?: { assignee?: string; isStale?: (owner: string | null) => boolean },
        actor?: string
    ): Issue | null;
    release(project: string, key: string, owner: string, status?: IssueStatus, actor?: string): Issue;
    counts(project: string): Record<IssueStatus, number>;
}

export type IssueStore = { DB: Database };

/** The issue service adds events and comments on top of the repository. */
export interface IssueService extends IssueRepository {
    comment(project: string, key: string, input: NewComment): Comment;
    comments(project: string, key: string): Comment[];
}
