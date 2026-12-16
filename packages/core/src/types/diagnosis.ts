/** Shapes for the "needs you" diagnosis: a plain problem, its evidence and its actions. */

export type ProblemKind =
    | 'merge-conflict'
    | 'merge-hook'
    | 'dirty-base'
    | 'quota'
    | 'budget'
    | 'verification-failed'
    | 'checks-failed'
    | 'integration-failed'
    | 'build-failed'
    | 'needs-human'
    | 'stopped'
    | 'stalled'
    | 'blocked'
    | 'push-failed'
    | 'missing-cli'
    | 'question';

/** Budget details attached to a `budget` problem so actions can resolve the row. */
export interface ProblemBudget {
    budgetId: number;
    scope: 'agent' | 'project' | 'portfolio';
    target: string;
    period: string;
    spendUsd: number;
    capUsd: number;
    percent: number;
    state: 'warning' | 'exceeded';
}

export type ProblemAction =
    | 'resolve'
    | 'agent-fix'
    | 'answer'
    | 'retry-merge'
    | 'mark-merged'
    | 'merge'
    | 'resume'
    | 'reverify'
    | 'unblock'
    | 'run-fresh'
    | 'clean'
    | 'stash'
    | 'commit-base'
    | 'push'
    | 'stop'
    | 'raise-cap'
    | 'override-once'
    | 'open';

export interface ProblemBlocked {
    reason: string;
    at?: string | null;
}

export interface ProblemSection {
    label: string;
    text: string;
    kind: 'text' | 'code';
}

export interface Problem {
    id: string;
    project: string;
    /** Empty for a project-level problem (`__base__`, `__push__`). */
    task: string;
    kind: ProblemKind;
    headline: string;
    summary: string;
    next: string;
    actions: ProblemAction[];
    primary: ProblemAction;
    excerpt: string;
    title?: string;
    state?: string;
    step?: string | null;
    since?: string | null;
    hasRun: boolean;
    runId?: number | null;
    worktree?: string | null;
    worktreeExists?: boolean;
    branch?: string | null;
    branchExists?: boolean;
    artifactDir?: string | null;
    conflictFiles?: string[];
    question?: string;
    warning?: string;
    blocked?: ProblemBlocked;
    budget?: ProblemBudget;
}

export interface ProblemDetail extends Problem {
    sections: ProblemSection[];
    labels: Record<string, string>;
}

export interface DiagnosedCheck {
    state?: string;
    exit?: number;
    durationS?: number;
    log?: string;
}
