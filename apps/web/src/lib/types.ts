/** Shapes returned by the API (apps/server). */

export const STATUSES = ['backlog', 'todo', 'in_progress', 'in_review', 'done', 'blocked', 'cancelled'] as const;
export type IssueStatus = (typeof STATUSES)[number];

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

export interface IssueDetail extends Issue {
    comments: Comment[];
    openBlockers: string[];
}

export interface Project {
    name: string;
    path: string;
    mode: 'managed' | 'track';
    exists: boolean;
    counts: Record<IssueStatus, number>;
}

export interface NewIssueInput {
    title: string;
    body?: string;
    status?: IssueStatus;
    priority?: number;
    labels?: string[];
    acceptance?: string[];
    assignee?: string;
}
