import type { ResolvedProject } from '@akoso/config';
import type { Agent } from './agent';
import type { PipelineContext } from './pipeline';

export interface SchedulerOptions {
    intervalMs?: number;
    /** Stop when there is no work left instead of looping forever. */
    once?: boolean;
    /** A lane with no writes in its run folder and no recent start is stalled. Default 20 min. */
    stallMs?: number;
    /** Clock in milliseconds (tests can advance it). */
    now?: () => number | Date;
    /** Max heartbeats started per tick per project (default 1, so builders are never starved). */
    heartbeatsPerTick?: number;
    /** T25 hook: return true to skip an agent that is over budget (default never over budget). */
    overBudget?: (agent: Agent, project: ResolvedProject) => boolean;
}

export interface Scheduler {
    tick(): Promise<boolean>;
    run(): Promise<void>;
    stop(): void;
    shutdown(): Promise<void>;
}

export type SchedulerLoader = () => PipelineContext;
