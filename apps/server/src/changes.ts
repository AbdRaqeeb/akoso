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

export interface ChangeFeed {
    check(force?: boolean): void;
    subscribe(listener: ChangeListener): () => void;
    start(): void;
    stop(): void;
    readonly version: number;
    readonly subscribers: number;
}

/** A plain-object change feed (no class). */
export function newChangeFeed(db: Database, intervalMs = 500): ChangeFeed {
    const listeners = new Set<ChangeListener>();
    let timer: ReturnType<typeof setInterval> | undefined;
    let last = 0;
    let version = 0;

    function dataVersion(): number {
        return (db.query('PRAGMA data_version').get() as { data_version: number }).data_version;
    }

    function check(force = false): void {
        const current = dataVersion();
        if (!force && current === last) return;
        last = current;
        version++;
        for (const listener of listeners) listener(version);
    }

    function subscribe(listener: ChangeListener): () => void {
        listeners.add(listener);
        return () => listeners.delete(listener);
    }

    function start(): void {
        if (timer) return;
        last = dataVersion();
        timer = setInterval(() => check(), intervalMs);
    }

    function stop(): void {
        if (timer) clearInterval(timer);
        timer = undefined;
    }

    return {
        check,
        subscribe,
        start,
        stop,
        get version() {
            return version;
        },
        get subscribers() {
            return listeners.size;
        },
    };
}
