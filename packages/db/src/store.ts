/**
 * SQLite store: one database per install, shared by the dashboard, the
 * supervisor, schedulers and run processes.
 *
 * - WAL mode: the dashboard can read while another process writes.
 * - busy_timeout: a writer waits for the lock instead of failing with
 *   "database is locked".
 * - Migrations run inside BEGIN IMMEDIATE, so two processes starting at once
 *   cannot apply the same migration twice.
 * - A database written by a newer Akoso is refused, never touched.
 */

import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { appError, dbPath, nowIso } from '@akoso/shared';
import { MIGRATIONS, SCHEMA_VERSION } from './migrations';

export const BUSY_TIMEOUT_MS = 5000;

/** Open the database, creating and migrating it if needed. Close it when done. */
export function openDb(path: string = dbPath()): Database {
    const memory = path === ':memory:';
    if (!memory) mkdirSync(dirname(path), { recursive: true });
    const db = new Database(path, { create: true, strict: true });
    db.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    db.run('PRAGMA foreign_keys = ON');
    try {
        if (!memory) {
            enableWal(db);
            db.run('PRAGMA synchronous = NORMAL');
        }
        migrate(db);
    } catch (error) {
        // Never leak the handle: on Windows an open handle keeps the file locked.
        db.close(true);
        throw error;
    }
    return db;
}

/**
 * Switch to WAL. Changing the journal mode needs an exclusive lock and SQLite
 * does not apply busy_timeout to it, so processes creating the file at the
 * same moment can get "database is locked". Retry until the timeout.
 */
function enableWal(db: Database): void {
    const deadline = Date.now() + BUSY_TIMEOUT_MS;
    for (let wait = 5; ; wait = Math.min(wait * 2, 100)) {
        try {
            const row = db.query('PRAGMA journal_mode').get() as { journal_mode: string };
            if (row.journal_mode === 'wal') return;
            db.run('PRAGMA journal_mode = WAL');
            return;
        } catch (error) {
            if (!String(error).includes('locked') || Date.now() > deadline) throw error;
            Bun.sleepSync(wait);
        }
    }
}

/** Run `fn` in a write transaction that takes the lock up front (BEGIN IMMEDIATE). */
export function writeTx<T>(db: Database, fn: () => T): T {
    return db.transaction(fn).immediate();
}

/** Open, use, and always close. */
export function withDb<T>(fn: (db: Database) => T, path?: string): T {
    const db = openDb(path);
    try {
        return fn(db);
    } finally {
        // Force-finalize cached statements so Windows releases the file at once.
        db.close(true);
    }
}

export function currentVersion(db: Database): number {
    const table = db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_version'").get();
    if (!table) return 0;
    const row = db.query('SELECT MAX(version) AS v FROM schema_version').get() as { v: number | null };
    return row.v ?? 0;
}

/** Apply every migration newer than the database. Returns the final version. */
export function migrate(db: Database): number {
    db.run('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    const found = currentVersion(db);
    if (found > SCHEMA_VERSION) {
        throw appError(
            'db/schema-too-new',
            `database schema v${found} is newer than this Akoso (v${SCHEMA_VERSION}); upgrade akoso`
        );
    }
    for (const migration of MIGRATIONS) {
        if (migration.version <= found) continue;
        if (migration.disableForeignKeys) db.run('PRAGMA foreign_keys = OFF');
        try {
            writeTx(db, () => {
                // Another process may have applied it while we waited for the lock.
                if (currentVersion(db) >= migration.version) return;
                db.run(migration.sql);
                db.run('INSERT INTO schema_version (version, applied_at) VALUES (?, ?)', [migration.version, nowIso()]);
            });
        } finally {
            if (migration.disableForeignKeys) db.run('PRAGMA foreign_keys = ON');
        }
    }
    return currentVersion(db);
}

export interface DbInfo {
    path: string;
    version: number;
    expected: number;
    journal: string;
    sizeBytes: number;
    error: string;
}

/** What `akoso doctor` shows. Never throws. */
export function dbInfo(path: string = dbPath()): DbInfo {
    const info: DbInfo = { path, version: 0, expected: SCHEMA_VERSION, journal: '', sizeBytes: 0, error: '' };
    try {
        withDb((db) => {
            info.version = currentVersion(db);
            info.journal = String((db.query('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode);
        }, path);
        for (const file of [path, `${path}-wal`]) {
            if (existsSync(file)) info.sizeBytes += statSync(file).size;
        }
    } catch (error) {
        info.error = error instanceof Error ? error.message : String(error);
    }
    return info;
}
