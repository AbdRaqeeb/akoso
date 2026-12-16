/** Client-side labels, tones and permission rules for the "needs you" problem inbox. */

import type { Tone } from '../components/ui';
import type { ProjectAction } from './permissions';
import type { Problem, ProblemAction, ProblemKind } from './types';

export const PROBLEM_ACTION_LABEL: Record<ProblemAction, string> = {
    resolve: 'Resolve conflicts here',
    'agent-fix': 'Let the agent fix it',
    answer: 'Answer and send back',
    'retry-merge': 'Retry merge',
    'mark-merged': 'Mark merged',
    merge: 'Merge',
    resume: 'Resume',
    reverify: 'Re-verify',
    unblock: 'Unblock (retry later)',
    'run-fresh': 'Start over',
    clean: 'Discard work',
    stash: 'Stash changes',
    'commit-base': 'Commit changes',
    push: 'Retry push',
    stop: 'Stop',
    'raise-cap': 'Raise cap',
    'override-once': 'Override once',
    open: 'Open run',
};

export const PROBLEM_KIND_LABEL: Record<ProblemKind, string> = {
    'merge-conflict': 'Merge conflict',
    'merge-hook': 'Commit hook',
    'dirty-base': 'Main checkout',
    quota: 'Quota or billing',
    budget: 'Budget',
    'verification-failed': 'Verification failed',
    'checks-failed': 'Checks failing',
    'integration-failed': 'Integration failed',
    'build-failed': 'Agent error',
    'needs-human': 'Needs a decision',
    stopped: 'Stopped',
    stalled: 'Stuck',
    blocked: 'Skipped',
    'push-failed': 'Push failed',
    'missing-cli': 'Missing CLI',
    question: 'Question',
};

export function problemKindLabel(kind: ProblemKind): string {
    return PROBLEM_KIND_LABEL[kind] ?? kind;
}

export function problemTone(kind: ProblemKind): Tone {
    if (kind === 'merge-conflict' || kind === 'integration-failed' || kind === 'merge-hook') return 'merge';
    if (
        kind === 'checks-failed' ||
        kind === 'verification-failed' ||
        kind === 'build-failed' ||
        kind === 'push-failed' ||
        kind === 'missing-cli'
    ) {
        return 'bad';
    }
    return 'wait';
}

/** Where a problem's task lives; project-level blockers have no task key. */
export function problemTaskLabel(problem: Pick<Problem, 'task' | 'kind' | 'budget'>): string {
    if (problem.kind === 'budget') {
        return problem.budget ? `${problem.budget.scope} · ${problem.budget.target}` : 'budget';
    }
    if (problem.task) return problem.task;
    return problem.kind === 'dirty-base' ? 'main checkout' : 'project';
}

/** The permission needed for a problem action; null means read-only (open detail). */
export function problemActionPermission(action: ProblemAction): ProjectAction | null {
    if (action === 'open') return null;
    if (action === 'unblock') return 'edit_issue';
    if (action === 'raise-cap' || action === 'override-once') return 'settings';
    return 'run';
}

export function canUseProblemAction(can: (action: ProjectAction) => boolean, action: ProblemAction): boolean {
    const needed = problemActionPermission(action);
    return needed === null || can(needed);
}

/** Hide mutating buttons the current role cannot use (viewers only get "Open run"). */
export function visibleProblemActions(
    problem: Pick<Problem, 'actions'>,
    can: (action: ProjectAction) => boolean
): ProblemAction[] {
    return problem.actions.filter((action) => canUseProblemAction(can, action));
}

/** Question answer boxes post to the issue comments endpoint, like the card sheet. */
export function questionAnswerUsesComment(problem: Pick<Problem, 'kind'>): boolean {
    return problem.kind === 'question';
}

/** Answering a waiting question needs comment permission on the project. */
export function canAnswerQuestion(can: (action: ProjectAction) => boolean): boolean {
    return can('comment');
}

/** Prepared route for the T11 conflict resolver. */
export function conflictResolverPath(problem: Pick<Problem, 'project' | 'task'>): string {
    return `/projects/${encodeURIComponent(problem.project)}/issues/${encodeURIComponent(problem.task)}/conflicts`;
}

export function problemIssuePath(
    problem: Pick<Problem, 'project' | 'task'> & { kind?: Problem['kind'] }
): string | null {
    if (!problem.task || problem.kind === 'budget') return null;
    return `/?project=${encodeURIComponent(problem.project)}&issue=${encodeURIComponent(problem.task)}`;
}
