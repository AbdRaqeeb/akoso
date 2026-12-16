/** Shared counts and labels for "Needs you" so the sidebar and Overview always agree. */

import type { Problem } from './types';

export interface NeedsYouCounts {
    /** Every open problem, including agent questions (problems are the Needs you list). */
    problems: number;
    /** The subset of problems that are waiting agent questions. */
    questions: number;
    /** Pending approvals from the Approvals page. */
    approvals: number;
    /** Problems plus pending approvals: the total the sidebar and Overvıew show. */
    total: number;
}

export function needsYouCounts(
    problems: readonly Pick<Problem, 'kind'>[] | undefined,
    approvals: readonly unknown[] | undefined
): NeedsYouCounts {
    const problemList = problems ?? [];
    const approvalList = approvals ?? [];
    const questions = problemList.filter((problem) => problem.kind === 'question').length;
    return {
        problems: problemList.length,
        questions,
        approvals: approvalList.length,
        total: problemList.length + approvalList.length,
    };
}

export function needsYouHeadline(total: number): string {
    if (total <= 0) return 'All clear';
    return `${total} thing${total === 1 ? '' : 's'} need${total === 1 ? 's' : ''} you`;
}

/** The question text to show on a question card, falling back to its excerpt. */
export function problemQuestionText(problem: Pick<Problem, 'question' | 'excerpt'>): string {
    return (problem.question || problem.excerpt || '').trim();
}

/** Where a question answer is posted: the issue comments endpoint, same as the card sheet. */
export function questionAnswerTarget(problem: Pick<Problem, 'kind' | 'project' | 'task'>): {
    project: string;
    task: string;
} | null {
    if (problem.kind !== 'question' || !problem.task) return null;
    return { project: problem.project, task: problem.task };
}
