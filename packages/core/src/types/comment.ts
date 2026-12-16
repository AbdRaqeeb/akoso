export interface Comment {
    id: number;
    author: string;
    authorKind: 'human' | 'agent' | 'system';
    /** The signed-in user behind a human comment, when known. */
    authorUserId: string | null;
    body: string;
    runId: number | null;
    createdAt: string;
}

export interface NewComment {
    author: string;
    body: string;
    authorKind?: Comment['authorKind'];
    authorUserId?: string | null;
    runId?: number | null;
}

export interface CommentRepository {
    create(issueId: number, input: NewComment): Comment;
    listByIssue(issueId: number): Comment[];
}
