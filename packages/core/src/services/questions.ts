/**
 * Waiting runs and the replies that resume them: find the human reply after a
 * question, and atomically claim it so only one scheduler/server lane resumes
 * the same run.
 */

import { nowIso } from '@akoso/shared';
import { newRunRepository } from '../repositories/run';
import type { IssueService } from '../types/issue';
import type { ClaimWaitingAnswerInput, PendingQuestionAnswer } from '../types/question';
import type { Run } from '../types/run';

/** The human comments posted after the run's question (or an explicit data.answer). */
export function pendingQuestionAnswer(run: Run, issueService: IssueService): PendingQuestionAnswer | undefined {
    if (run.state !== 'waiting') return undefined;
    const issue = issueService.get(run.project, run.task);
    if (!issue || issue.status === 'done' || issue.status === 'cancelled') return undefined;
    const questionCommentId = Number(run.data.question_comment_id ?? 0);
    const questionAt = typeof run.data.question_at === 'string' ? run.data.question_at : '';
    const comments = issueService
        .comments(run.project, run.task)
        .filter((comment) => {
            if (comment.authorKind !== 'human' || !comment.body.trim()) return false;
            if (Number.isFinite(questionCommentId) && questionCommentId > 0) return comment.id > questionCommentId;
            if (questionAt) return comment.createdAt >= questionAt;
            return true;
        })
        .sort((a, b) => a.id - b.id);
    if (comments.length) {
        return {
            text: comments
                .map((comment) => comment.body.trim())
                .filter(Boolean)
                .join('\n\n'),
            comment: comments[comments.length - 1],
        };
    }
    const explicit = typeof run.data.answer === 'string' ? run.data.answer.trim() : '';
    if (explicit) return { text: explicit };
    return undefined;
}

/**
 * Move a waiting run to `fixing` (answering question) for the first reply.
 * Returns undefined when a reply is missing or another lane claimed it first.
 */
export function claimWaitingAnswer(input: ClaimWaitingAnswerInput): Run | undefined {
    const { db, run, issueService, bus, actor } = input;
    const reply = pendingQuestionAnswer(run, issueService);
    if (!reply) return undefined;
    const runs = newRunRepository({ DB: db });
    const claimed = runs.updateIfState(run.id, 'waiting', {
        state: 'fixing',
        step: 'answering question',
        data: {
            answer: reply.text,
            answer_comment_id: reply.comment?.id ?? null,
            answer_at: nowIso(),
            pid: null,
            stalled: null,
            stalled_at: null,
            retry_after: null,
            error: null,
            error_kind: null,
        },
        finished: false,
    });
    if (!claimed) return undefined;
    void bus?.emit({
        type: 'run.state_changed',
        project: claimed.project,
        task: claimed.task,
        runId: claimed.id,
        from: 'waiting',
        to: 'fixing',
    });
    const issue = issueService.get(claimed.project, claimed.task);
    if (issue && issue.status !== 'in_progress' && issue.status !== 'cancelled') {
        issueService.setStatus(claimed.project, claimed.task, 'in_progress', actor);
    }
    return claimed;
}
