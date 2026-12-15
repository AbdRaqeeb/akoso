/**
 * Tell dashboards when the database changed, whoever changed it.
 *
 * The CLI, the scheduler and agents write from other processes, so the
 * server's own event bus does not see their changes. SQLite's
 * `PRAGMA data_version` changes whenever another connection commits; polling
 * it twice a second is cheap and catches everything.
 */

import type { Database } from '@alakoso/db';

export type ChangeListener = (version: number) => void;

export class ChangeFeed {
    private listeners = new Set<ChangeListener>();
    private timer: ReturnType<typeof setInterval> | undefined;
    private last = 0;
    /** Bumped on every change seen, from this process or another. */
    version = 0;

    constructor(
        private db: Database,
        private intervalMs = 500
    ) {}

    private dataVersion(): number {
        return (this.db.query('PRAGMA data_version').get() as { data_version: number }).data_version;
    }

    start(): void {
        if (this.timer) return;
        this.last = this.dataVersion();
        this.timer = setInterval(() => this.check(), this.intervalMs);
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer);
        this.timer = undefined;
    }

    /** Check now; also called after this server's own writes (data_version ignores them). */
    check(force = false): void {
        const current = this.dataVersion();
        if (!force && current === this.last) return;
        this.last = current;
        this.version++;
        for (const listener of this.listeners) listener(this.version);
    }

    subscribe(listener: ChangeListener): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    get subscribers(): number {
        return this.listeners.size;
    }
}
