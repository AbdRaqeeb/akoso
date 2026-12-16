/**
 * Unattended supervisor (ported from Agent Room's supervisor.py):
 * keeps one in-process scheduler running for every registered managed project
 * with autopilot on, rereading the project list every minute, catching tick
 * errors per project and restarting a scheduler that has gone silent.
 */

import { listProjects, loadProject, loadSettings } from '@akoso/config';
import type { Database } from '@akoso/db';
import { logger } from '@akoso/shared';
import type { PipelineContext } from '../types/pipeline';
import type { Registry } from '../types/registry';
import type { Scheduler, SchedulerOptions } from '../types/scheduler';
import type { Supervisor, SupervisorOptions } from '../types/supervisor';
import { pruneRuns } from './maintenance';
import { newScheduler } from './scheduler';
import { telemetryFromSettings } from './telemetry';

interface Entry {
    path: string;
    scheduler: Scheduler;
    lastTickAt: number;
    inFlight: boolean;
}

/** Build the supervisor over a database and registry. */
export function newSupervisor(opts: SupervisorOptions): Supervisor;
export function newSupervisor(
    db: Database,
    registry: Registry,
    opts?: Omit<SupervisorOptions, 'db' | 'registry'>
): Supervisor;
export function newSupervisor(
    first: SupervisorOptions | Database,
    registryArg?: Registry,
    extra: Omit<SupervisorOptions, 'db' | 'registry'> = {}
): Supervisor {
    const opts: SupervisorOptions =
        typeof first === 'object' && first !== null && 'db' in first
            ? (first as SupervisorOptions)
            : { ...extra, db: first as Database, registry: registryArg as Registry };
    const db = opts.db;
    const registry = opts.registry;
    const intervalMs = opts.intervalMs ?? 2000;
    const scanMs = opts.scanMs ?? 60_000;
    const restartMs = opts.restartMs ?? 10 * 60_000;
    const pruneIntervalMs = opts.pruneIntervalMs ?? 24 * 60 * 60 * 1000;
    const once = opts.once ?? false;
    const clock = opts.now ?? (() => Date.now());
    const log = opts.log ?? (() => {});
    const telemetry = opts.telemetry ?? telemetryFromSettings(loadSettings());
    const entries = new Map<string, Entry>();
    const pendingShutdowns = new Set<Promise<void>>();
    const retired = new WeakSet<Scheduler>();
    let lastScanAt: number | undefined;
    let lastPruneAt: number | undefined;
    let stopped = false;
    let sleeping: { timer: ReturnType<typeof setTimeout>; resolve: () => void } | undefined;

    function nowMs(): number {
        const value = clock();
        return value instanceof Date ? value.getTime() : value;
    }

    function wake(): void {
        if (!sleeping) return;
        clearTimeout(sleeping.timer);
        const resolve = sleeping.resolve;
        sleeping = undefined;
        resolve();
    }

    function wait(ms: number): Promise<void> {
        if (stopped) return Promise.resolve();
        return new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
                if (sleeping?.timer === timer) sleeping = undefined;
                resolve();
            }, ms);
            sleeping = { timer, resolve };
        });
    }

    /** Names of projects with a scheduler right now. */
    function activeProjects(): string[] {
        return [...entries.keys()];
    }

    function schedulerFor(name: string): Scheduler | undefined {
        return entries.get(name)?.scheduler;
    }

    /** Stop ticking and retiring schedulers; use shutdown() to wait for their lanes to finish. */
    function stop(): void {
        stopped = true;
        for (const entry of entries.values()) retire(entry.scheduler);
        wake();
    }

    /** Stop every scheduler and wait until all of their lanes have released their files and processes. */
    async function shutdown(): Promise<void> {
        stop();
        await waitPendingShutdowns();
    }

    function retire(scheduler: Scheduler): void {
        if (retired.has(scheduler)) return;
        retired.add(scheduler);
        let tracked: Promise<void>;
        const done = scheduler.shutdown().catch((error) => {
            log(`scheduler shutdown error: ${error instanceof Error ? error.message : String(error)}`);
        });
        tracked = done.finally(() => pendingShutdowns.delete(tracked));
        pendingShutdowns.add(tracked);
    }

    async function waitPendingShutdowns(): Promise<void> {
        while (pendingShutdowns.size) await Promise.all([...pendingShutdowns]);
    }

    /** Prune old run artifacts once per day (first tick, then every pruneIntervalMs). */
    async function maybePrune(now: number): Promise<void> {
        if (opts.pruneDisabled) return;
        if (lastPruneAt !== undefined && now - lastPruneAt < pruneIntervalMs) return;
        lastPruneAt = now;
        try {
            const settings = opts.retention ? undefined : loadSettings();
            const keepDays = opts.retention?.runs_days ?? settings?.retention.runs_days ?? 30;
            const keepPerTask = opts.retention?.keep_last_per_task ?? settings?.retention.keep_last_per_task ?? 3;
            const runPrune = opts.prune ?? pruneRuns;
            const report = await runPrune({
                DB: db,
                runsRoot: opts.runsRoot,
                keepDays,
                keepPerTask,
                dryRun: false,
                vacuum: true,
                now: () => now,
            });
            logger.info(
                {
                    removedRuns: report.removedRuns,
                    removedFolders: report.removedFolders,
                    removedFiles: report.removedFiles,
                    removedBytes: report.removedBytes,
                    keptRuns: report.keptRuns,
                    vacuumed: report.vacuumed,
                },
                '[Supervisor][Prune] old run artifacts pruned'
            );
        } catch (error) {
            lastPruneAt = now;
            logger.error({ err: error }, '[Supervisor][Prune] prune failed');
        }
    }

    /** Run until stop(), or one pass when constructed with `once`. */
    async function run(): Promise<void> {
        if (once) {
            const firstNow = nowMs();
            refresh(true, firstNow);
            await maybePrune(firstNow);
            await Promise.all(
                [...entries.entries()].map(async ([name, entry]) => {
                    try {
                        await entry.scheduler.run();
                    } catch (error) {
                        log(`${name}: ${error instanceof Error ? error.message : String(error)}`);
                    }
                })
            );
            for (const entry of entries.values()) retire(entry.scheduler);
            entries.clear();
            await waitPendingShutdowns();
            return;
        }
        refresh(true, nowMs());
        await maybePrune(nowMs());
        while (!stopped) {
            const now = nowMs();
            await maybePrune(now);
            refresh(false, now);
            checkRestarts(now);
            for (const [name, entry] of entries) {
                void tickEntry(name, entry);
            }
            await wait(intervalMs);
        }
        await waitPendingShutdowns();
    }

    /** One supervisor pass: refresh projects, restart silent schedulers, tick every project. */
    async function tick(): Promise<boolean> {
        const now = nowMs();
        await maybePrune(now);
        let did = refresh(true, now);
        if (checkRestarts(now)) did = true;
        const results = await Promise.all(
            [...entries.entries()].map(async ([name, entry]) => {
                if (entry.inFlight) return false;
                return (await tickEntry(name, entry)) ?? false;
            })
        );
        return did || results.some(Boolean);
    }

    function tickEntry(name: string, entry: Entry): Promise<boolean> | undefined {
        if (stopped || entry.inFlight) return undefined;
        entry.inFlight = true;
        return (async () => {
            try {
                const changed = await entry.scheduler.tick();
                entry.lastTickAt = nowMs();
                return changed;
            } catch (error) {
                entry.lastTickAt = nowMs();
                log(`${name}: tick error: ${error instanceof Error ? error.message : String(error)}`);
                return false;
            } finally {
                entry.inFlight = false;
            }
        })();
    }

    function makeEntry(name: string, path: string, now: number): Entry {
        const load = (): PipelineContext => ({
            db: db,
            registry: registry,
            project: loadProject(path),
            bus: opts.bus,
            runsRoot: opts.runsRoot,
            log: opts.log,
            telemetry,
        });
        const schedulerOpts: SchedulerOptions = {
            intervalMs: intervalMs,
            once: once,
            stallMs: opts.stallMs,
            now: opts.now,
        };
        const scheduler = opts.createScheduler
            ? opts.createScheduler(name, load, schedulerOpts)
            : newScheduler(load, schedulerOpts);
        return { path, scheduler, lastTickAt: now, inFlight: false };
    }

    function refresh(force: boolean, now: number): boolean {
        if (!force && lastScanAt !== undefined && now - lastScanAt < scanMs) return false;
        lastScanAt = now;
        let did = false;
        const rows = listProjects(db).filter((row) => row.mode === 'managed');
        const wanted = new Map<string, string>();
        for (const row of rows) {
            try {
                const cfg = loadProject(row.path);
                if (cfg.limits.autopilot) wanted.set(row.name, row.path);
            } catch (error) {
                log(`${row.name}: config error: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
        for (const [name, entry] of [...entries]) {
            const path = wanted.get(name);
            if (path === entry.path) continue;
            retire(entry.scheduler);
            entries.delete(name);
            did = true;
            if (path === undefined) log(`${name}: autopilot off; scheduler stopped`);
        }
        for (const [name, path] of wanted) {
            if (entries.has(name)) continue;
            entries.set(name, makeEntry(name, path, now));
            log(`${name}: autopilot on; scheduler started`);
            did = true;
        }
        return did;
    }

    function checkRestarts(now: number): boolean {
        let did = false;
        for (const [name, entry] of [...entries]) {
            if (now - entry.lastTickAt <= restartMs) continue;
            retire(entry.scheduler);
            entries.set(name, makeEntry(name, entry.path, now));
            log(`${name}: scheduler silent for 10 minutes; restarted`);
            did = true;
        }
        return did;
    }

    return { activeProjects, schedulerFor, stop, shutdown, run, tick };
}
