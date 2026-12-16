/** Comments SQL: one thread per issue. */

import { type Database, writeTx } from '@akoso/db';
import { nowIso } from '@akoso/shared';
import type { Comment, CommentRepository, NewComment } from '../types/comment';

interface Row {
    id: number;
    author: string;
    author_kind: Comment['authorKind'];
    author_user_id: string | null;
    body: string;
    run_id: number | null;
    created_at: string;
}

export function newCommentRepository({ DB }: { DB: Database }): CommentRepository {
    const db = DB;

    function create(issueId: number, input: NewComment): Comment {
        const now = nowIso();
        return writeTx(db, () => {
            const result = db.run(
                'INSERT INTO comments (issue_id, author, author_kind, author_user_id, body, run_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
                [
                    issueId,
                    input.author,
                    input.authorKind ?? 'human',
                    input.authorUserId ?? null,
                    input.body,
                    input.runId ?? null,
                    now,
                ]
            );
            db.run('UPDATE issues SET updated_at = ? WHERE id = ?', [now, issueId]);
            return {
                id: Number(result.lastInsertRowid),
                author: input.author,
                authorKind: input.authorKind ?? 'human',
                authorUserId: input.authorUserId ?? null,
                body: input.body,
                runId: input.runId ?? null,
                createdAt: now,
            };
        });
    }

    function listByIssue(issueId: number): Comment[] {
        const rows = db
            .query(
                'SELECT id, author, author_kind, author_user_id, body, run_id, created_at FROM comments WHERE issue_id = ? ORDER BY id'
            )
            .all(issueId) as Row[];
        return rows.map((r) => ({
            id: r.id,
            author: r.author,
            authorKind: r.author_kind,
            authorUserId: r.author_user_id,
            body: r.body,
            runId: r.run_id,
            createdAt: r.created_at,
        }));
    }

    return { create, listByIssue };
}
