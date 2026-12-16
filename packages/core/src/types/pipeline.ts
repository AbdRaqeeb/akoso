import type { AgentRole } from '@akoso/adapter-sdk';
import type { ResolvedProject } from '@akoso/config';
import type { Database, IssueStatus } from '@akoso/db';
import type { EventBus } from './events';
import type { IssueService } from './issue';
import type { Registry } from './registry';
import type { Run, RunService } from './run';
import type { Telemetry, TelemetrySpanContext, TelemetrySpanHandle } from './telemetry';

export type RunState =
    | 'queued'
    | 'briefing'
    | 'researching'
    | 'building'
    | 'checking'
    | 'verifying'
    | 'fixing'
    | 'built'
    | 'passed'
    | 'merging'
    | 'merged'
    | 'needs-human'
    | 'waiting'
    | 'failed'
    | 'stopped';

export interface PipelineContext {
    db: Database;
    registry: Registry;
    project: ResolvedProject;
    bus?: EventBus;
    signal?: AbortSignal;
    /** Run artifacts go in `<runsRoot>/<task>/<run id>`. Default `<data>/runs/<project>`. */
    runsRoot?: string;
    /** Progress lines for a terminal. */
    log?: (line: string) => void;
    /** Signed-in user id responsible for this action (attribution). */
    actor?: string;
    /** OTLP telemetry exporter; omitted or disabled means no spans/metrics are sent. */
    telemetry?: Telemetry;
}

export interface RunTaskOptions {
    autoMerge?: boolean;
    /** Remove an existing worktree and branch and start over. */
    fresh?: boolean;
    /** Continue in the existing worktree. */
    resume?: boolean;
    /** Instruction for a resumed run. */
    note?: string;
    /** A person's reply to an `ask` question: resumes the same session with this answer. */
    answer?: string;
    maxFixRounds?: number;
    /** Stop after the builder's checks pass, waiting for a verifier slot (the scheduler uses this). */
    stopAfterChecks?: boolean;
    /** Per-role runner/model for this run only. */
    overrides?: Partial<Record<AgentRole, { runner?: string; model?: string }>>;
    /** With resume: keep the round count and the open findings, so the builder fixes them. */
    continueRound?: boolean;
}

export interface VerifyTaskOptions {
    /** Per-role runner/model for this run only. */
    overrides?: RunTaskOptions['overrides'];
}

export interface MergeOptions {
    /** Merge even if the run has not passed. */
    force?: boolean;
    /** On a conflict, send the task back to the builder once (the scheduler picks it up). */
    autoFix?: boolean;
    /** Parent telemetry span (used when an auto-merge runs inside a run trace). */
    parent?: TelemetrySpanContext;
}

export interface RunControl {
    readonly ctx: PipelineContext;
    readonly runs: RunService;
    readonly issues: IssueService;
    run: Run;
    readonly dir: string;
    readonly data: Record<string, unknown>;
    /** Root span of the current operation (run/verify/merge), when telemetry is enabled. */
    readonly span?: TelemetrySpanHandle;
    /** Replace secret values in text (project secrets resolved for this run). */
    maskText(text: string): string;
    event(actor: string, kind: import('./run').EventKind, text: string): void;
    save(data: Record<string, unknown>): void;
    state(to: RunState, step: string | null, data?: Record<string, unknown>, finished?: boolean): void;
    moveCard(status: IssueStatus): void;
    say(body: string): void;
    overBudget(): boolean;
}
