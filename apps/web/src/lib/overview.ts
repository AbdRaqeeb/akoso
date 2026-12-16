/** Pure helpers for the Overview page: latest run per task, running and ready-to-merge groups. */

import { RUN_ACTIVE } from './format';
import type { Run } from './types';

export interface OverviewRunGroups {
    running: Run[];
    readyToMerge: Run[];
    waitingForVerifier: Run[];
}

/** The newest run for each project/task pair, assuming the API lists runs newest first. */
export function latestRunsPerTask(runs: readonly Run[]): Run[] {
    const latest = new Map<string, Run>();
    for (const run of runs) {
        const key = `${run.project}\t${run.task}`;
        if (!latest.has(key)) latest.set(key, run);
    }
    return [...latest.values()];
}

/** Split the latest per-task runs into active, passed and built groups. */
export function overviewRunGroups(runs: readonly Run[]): OverviewRunGroups {
    const latest = latestRunsPerTask(runs);
    return {
        running: latest.filter((run) => RUN_ACTIVE.has(run.state)),
        readyToMerge: latest.filter((run) => run.state === 'passed'),
        waitingForVerifier: latest.filter((run) => run.state === 'built'),
    };
}

/** How many runs the sidebar and Overview call running. */
export function runningCount(runs: readonly Run[] | undefined): number {
    return overviewRunGroups(runs ?? []).running.length;
}

/** Projects with a currently active run (used for the sidebar busy dot). */
export function runningProjects(runs: readonly Run[] | undefined): Set<string> {
    const active = new Set<string>();
    for (const run of runs ?? []) if (RUN_ACTIVE.has(run.state)) active.add(run.project);
    return active;
}
