import type { Database } from '@akoso/db';
import type { EventBus } from './events';
import type { PipelineContext } from './pipeline';
import type { Registry } from './registry';
import type { Scheduler, SchedulerOptions } from './scheduler';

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
    /** Test hook: build the Scheduler for one project. */
    createScheduler?: (name: string, load: () => PipelineContext, opts: SchedulerOptions) => Scheduler;
}

export interface Supervisor {
    activeProjects(): string[];
    schedulerFor(name: string): Scheduler | undefined;
    stop(): void;
    shutdown(): Promise<void>;
    run(): Promise<void>;
    tick(): Promise<boolean>;
}
