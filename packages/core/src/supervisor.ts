/**
 * Unattended supervisor (ported from Agent Room's supervisor.py):
 * keeps one in-process Scheduler running for every registered managed project
 * with autopilot on, rereading the project list every minute, catching tick
 * errors per project and restarting a scheduler that has gone silent.
 */

import { listProjects, loadProject } from '@akoso/config';
import type { Database } from '@akoso/db';
import type { EventBus } from './events';
import type { PipelineContext } from './pipeline/task';
import type { Registry } from './registry';
import { Scheduler, type SchedulerOptions } from './scheduler';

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

interface Entry {
    path: string;
    scheduler: Scheduler;
    lastTickAt: number;
    inFlight: boolean;
}

export class Supervisor {
    private readonly opts: SupervisorOptions;
    private readonly db: Database;
    private readonly registry: Registry;
    private readonly intervalMs: number;
    private readonly scanMs: number;
    private readonly restartMs: number;
    private readonly once: boolean;
    private readonly clock: () => number | Date;
    private readonly log: (line: string) => void;
    private readonly entries = new Map<string, Entry>();
    private readonly pendingShutdowns = new Set<Promise<void>>();
    private readonly retired = new WeakSet<Scheduler>();
    private lastScanAt: number | undefined;
    private stopped = false;
    private sleeping: { timer: ReturnType<typeof setTimeout>; resolve: () => void } | undefined;

    constructor(opts: SupervisorOptions);
    constructor(db: Database, registry: Registry, opts?: Omit<SupervisorOptions, 'db' | 'registry'>);
    constructor(
        first: SupervisorOptions | Database,
        registry?: Registry,
        extra: Omit<SupervisorOptions, 'db' | 'registry'> = {}
    ) {
        this.opts =
            typeof first === 'object' && first !== null && 'db' in first
                ? (first as SupervisorOptions)
                : { ...extra, db: first as Database, registry: registry as Registry };
        this.db = this.opts.db;
        this.registry = this.opts.registry;
        this.intervalMs = this.opts.intervalMs ?? 2000;
        this.scanMs = this.opts.scanMs ?? 60_000;
        this.restartMs = this.opts.restartMs ?? 10 * 60_000;
        this.once = this.opts.once ?? false;
        this.clock = this.opts.now ?? (() => Date.now());
        this.log = this.opts.log ?? (() => {});
    }

    private nowMs(): number {
        const value = this.clock();
        return value instanceof Date ? value.getTime() : value;
    }

    private wake(): void {
        if (!this.sleeping) return;
        clearTimeout(this.sleeping.timer);
        const resolve = this.sleeping.resolve;
        this.sleeping = undefined;
        resolve();
    }

    private wait(ms: number): Promise<void> {
        if (this.stopped) return Promise.resolve();
        return new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
                if (this.sleeping?.timer === timer) this.sleeping = undefined;
                resolve();
            }, ms);
            this.sleeping = { timer, resolve };
        });
    }

    /** Names of projects with a scheduler right now. */
    activeProjects(): string[] {
        return [...this.entries.keys()];
    }

    schedulerFor(name: string): Scheduler | undefined {
        return this.entries.get(name)?.scheduler;
    }

    /** Stop ticking and retiring schedulers; use shutdown() to wait for their lanes to finish. */
    stop(): void {
        this.stopped = true;
        for (const entry of this.entries.values()) this.retire(entry.scheduler);
        this.wake();
    }

    /** Stop every scheduler and wait until all of their lanes have released their files and processes. */
    async shutdown(): Promise<void> {
        this.stop();
        await this.waitPendingShutdowns();
    }

    private retire(scheduler: Scheduler): void {
        if (this.retired.has(scheduler)) return;
        this.retired.add(scheduler);
        let tracked: Promise<void>;
        const done = scheduler.shutdown().catch((error) => {
            this.log(`scheduler shutdown error: ${error instanceof Error ? error.message : String(error)}`);
        });
        tracked = done.finally(() => this.pendingShutdowns.delete(tracked));
        this.pendingShutdowns.add(tracked);
    }

    private async waitPendingShutdowns(): Promise<void> {
        while (this.pendingShutdowns.size) await Promise.all([...this.pendingShutdowns]);
    }

    /** Run until stop(), or one pass when constructed with `once`. */
    async run(): Promise<void> {
        if (this.once) {
            this.refresh(true, this.nowMs());
            await Promise.all(
                [...this.entries.entries()].map(async ([name, entry]) => {
                    try {
                        await entry.scheduler.run();
                    } catch (error) {
                        this.log(`${name}: ${error instanceof Error ? error.message : String(error)}`);
                    }
                })
            );
            for (const entry of this.entries.values()) this.retire(entry.scheduler);
            this.entries.clear();
            await this.waitPendingShutdowns();
            return;
        }
        this.refresh(true, this.nowMs());
        while (!this.stopped) {
            const now = this.nowMs();
            this.refresh(false, now);
            this.checkRestarts(now);
            for (const [name, entry] of this.entries) {
                void this.tickEntry(name, entry);
            }
            await this.wait(this.intervalMs);
        }
        await this.waitPendingShutdowns();
    }

    /** One supervisor pass: refresh projects, restart silent schedulers, tick every project. */
    async tick(): Promise<boolean> {
        const now = this.nowMs();
        let did = this.refresh(true, now);
        if (this.checkRestarts(now)) did = true;
        const results = await Promise.all(
            [...this.entries.entries()].map(async ([name, entry]) => {
                if (entry.inFlight) return false;
                return (await this.tickEntry(name, entry)) ?? false;
            })
        );
        return did || results.some(Boolean);
    }

    private tickEntry(name: string, entry: Entry): Promise<boolean> | undefined {
        if (this.stopped || entry.inFlight) return undefined;
        entry.inFlight = true;
        return (async () => {
            try {
                const changed = await entry.scheduler.tick();
                entry.lastTickAt = this.nowMs();
                return changed;
            } catch (error) {
                entry.lastTickAt = this.nowMs();
                this.log(`${name}: tick error: ${error instanceof Error ? error.message : String(error)}`);
                return false;
            } finally {
                entry.inFlight = false;
            }
        })();
    }

    private makeEntry(name: string, path: string, now: number): Entry {
        const load = (): PipelineContext => ({
            db: this.db,
            registry: this.registry,
            project: loadProject(path),
            bus: this.opts.bus,
            runsRoot: this.opts.runsRoot,
            log: this.opts.log,
        });
        const schedulerOpts: SchedulerOptions = {
            intervalMs: this.intervalMs,
            once: this.once,
            stallMs: this.opts.stallMs,
            now: this.opts.now,
        };
        const scheduler = this.opts.createScheduler
            ? this.opts.createScheduler(name, load, schedulerOpts)
            : new Scheduler(load, schedulerOpts);
        return { path, scheduler, lastTickAt: now, inFlight: false };
    }

    private refresh(force: boolean, now: number): boolean {
        if (!force && this.lastScanAt !== undefined && now - this.lastScanAt < this.scanMs) return false;
        this.lastScanAt = now;
        let did = false;
        const rows = listProjects(this.db).filter((row) => row.mode === 'managed');
        const wanted = new Map<string, string>();
        for (const row of rows) {
            try {
                const cfg = loadProject(row.path);
                if (cfg.limits.autopilot) wanted.set(row.name, row.path);
            } catch (error) {
                this.log(`${row.name}: config error: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
        for (const [name, entry] of [...this.entries]) {
            const path = wanted.get(name);
            if (path === entry.path) continue;
            this.retire(entry.scheduler);
            this.entries.delete(name);
            did = true;
            if (path === undefined) this.log(`${name}: autopilot off; scheduler stopped`);
        }
        for (const [name, path] of wanted) {
            if (this.entries.has(name)) continue;
            this.entries.set(name, this.makeEntry(name, path, now));
            this.log(`${name}: autopilot on; scheduler started`);
            did = true;
        }
        return did;
    }

    private checkRestarts(now: number): boolean {
        let did = false;
        for (const [name, entry] of [...this.entries]) {
            if (now - entry.lastTickAt <= this.restartMs) continue;
            this.retire(entry.scheduler);
            this.entries.set(name, this.makeEntry(name, entry.path, now));
            this.log(`${name}: scheduler silent for 10 minutes; restarted`);
            did = true;
        }
        return did;
    }
}
