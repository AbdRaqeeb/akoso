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

export type RunState =
    | 'queued'
    | 'briefing'
    | 'researching'
    | 'building'
    | 'checking'
    | 'verifying'
    | 'fixing'
    | 'built'
    | 'merging'
    | 'passed'
    | 'merged'
    | 'needs-human'
    | 'failed'
    | 'stopped';

export interface CheckInfo {
    state?: string;
    exit?: number;
    durationS?: number;
    log?: string;
    tail?: string;
}

export interface RunEvent {
    ts: string;
    actor: string;
    kind: string;
    text: string;
    detail?: unknown;
}

export interface Run {
    id: number;
    project: string;
    task: string;
    issueId: number | null;
    state: RunState | string;
    step: string | null;
    branch: string | null;
    worktree: string | null;
    artifactDir: string | null;
    costUsd: number;
    data: Record<string, unknown>;
    startedAt: string;
    updatedAt: string;
    finishedAt: string | null;
}

export interface RunDetail extends Run {
    events: RunEvent[];
}

export interface PipelineRun {
    state: string;
    step?: string | null;
    verdict?: 'PASS' | 'FAIL' | null;
    checks?: Record<string, CheckInfo> | null;
}

export type RunAction = 'run' | 'resume' | 'verify' | 'merge' | 'clean';

export interface ActivityEvent {
    ts: string;
    project: string;
    task: string;
    tone: 'good' | 'bad' | 'warn' | 'info';
    text: string;
}

export interface GitState {
    project: string;
    git: {
        branch?: string;
        head?: string;
        short?: string;
        subject?: string;
        when?: string;
        clean?: boolean;
        changes?: number;
        status?: string[];
        remote?: string;
        remoteLink?: string;
        upstream?: string;
        ahead?: number | null;
        behind?: number | null;
        worktrees?: number;
        branchCount?: number;
    };
    remotes?: { name: string; url: string; link: string }[];
    branches?: { name: string; sha: string; current: boolean }[];
    worktrees?: { path: string; branch: string; head: string }[];
}

export interface AgentSetting {
    runner: string;
    model: string;
    timeout_min: number;
}

export interface Settings {
    project: string;
    agents: Record<string, AgentSetting>;
    limits: { autopilot: boolean; auto_merge: boolean };
    fallbacks: { runner: string; model: string }[];
    runners: string[];
}

export type ProblemKind = 'blocked' | 'needs-human' | 'failed';

export interface Problem {
    id: string;
    project: string;
    task: string;
    kind: ProblemKind;
    headline: string;
    summary: string;
    actions: RunAction[];
}
