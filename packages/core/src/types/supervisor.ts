import type { Database } from '@akoso/db';
import type { EventBus } from './events';
import type { PruneOptions, PruneReport } from './maintenance';
import type { PipelineContext } from './pipeline';
import type { Registry } from './registry';
import type { Scheduler, SchedulerOptions } from './scheduler';
import type { Telemetry } from './telemetry';

export interface SupervisorOptions {
    db: Database;
    registry: Registry;
    bus?: EventBus;
    runsRoot?: string;
    log?: (line: string) => void;
    /** How often the supervisor ticks each project's scheduler. Default 2 s. */
    intervalMs?: number;
    /** How often the registered project list is reread. Default 1 minute. */
    scanMs?: number;
    /** Restart a scheduler that has not ticked for this long. Default 10 minutes. */
    restartMs?: number;
    /** Passed to each Scheduler (stall threshold, clock). */
    stallMs?: number;
    now?: () => number | Date;
    /** Run one pass and return when idle instead of looping. */
    once?: boolean;
    /** How often old run artifacts are pruned. Default 24 hours. */
    pruneIntervalMs?: number;
    /** Override `retention` from settings.json (tests / callers). */
    retention?: { runs_days?: number; keep_last_per_task?: number };
    /** Test hook: replace the default prune implementation. */
    prune?: (options: PruneOptions) => PruneReport | Promise<PruneReport>;
    /** Disable automatic pruning (tests that only exercise scheduling). */
    pruneDisabled?: boolean;
    /** Test hook: build the Scheduler for one project. */
    createScheduler?: (name: string, load: () => PipelineContext, opts: SchedulerOptions) => Scheduler;
    /** OTLP exporter handed to pipeline lanes; defaults from settings.json. */
    telemetry?: Telemetry;
}

export interface Supervisor {
    activeProjects(): string[];
    schedulerFor(name: string): Scheduler | undefined;
    stop(): void;
    shutdown(): Promise<void>;
    run(): Promise<void>;
    tick(): Promise<boolean>;
}
