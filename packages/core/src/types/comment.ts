export interface Comment {
    id: number;
    author: string;
    authorKind: 'human' | 'agent' | 'system';
    body: string;
    runId: number | null;
    createdAt: string;
}

export interface NewComment {
    author: string;
    body: string;
    authorKind?: Comment['authorKind'];
    runId?: number | null;
}

export interface CommentRepository {
    create(issueId: number, input: NewComment): Comment;
    listByIssue(issueId: number): Comment[];
}
