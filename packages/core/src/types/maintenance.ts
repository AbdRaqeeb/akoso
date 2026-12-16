/**
 * Retention/prune, backup/restore and the small pid files that tell them
 * whether an Akoso service (dashboard, supervisor, preview) is still running.
 */

import type { Database } from '@akoso/db';
import type { PreviewRepository } from './preview';

export interface MaintenanceStore {
    DB: Database;
}

export interface MaintenanceRepository {
    /** Rebuild the database file, reclaiming free pages. */
    vacuum(): void;
    /** Write a consistent snapshot of the open database to `path` (VACUUM INTO). */
    vacuumInto(path: string): void;
    /** PRAGMA integrity_check rows; a healthy database returns ['ok']. */
    integrityCheck(): string[];
}

export interface PruneOptions {
    DB: Database;
    /** Base run root (`<runsRoot>/<project>/<task>/<runId>`). Default `<data>/runs`. */
    runsRoot?: string;
    /** Delete runs whose last write is older than this many days. Default 30. */
    keepDays?: number;
    /** Always keep this many newest runs per task, regardless of age. Default 3. */
    keepPerTask?: number;
    /** Run states that are never pruned. Defaults to every non-terminal state plus waiting/built/passed. */
    activeStates?: string[];
    /** Report what would be removed without touching files or vacuuming. */
    dryRun?: boolean;
    /** Run SQLite VACUUM after an actual prune. Default true. */
    vacuum?: boolean;
    /** Clock in milliseconds or a Date (tests can advance it). */
    now?: () => number | Date;
}

export type PruneReason = 'latest' | 'keep-last' | 'active' | 'recent' | 'old' | 'missing' | 'unsafe-path';

export interface PruneRunDecision {
    runId: number;
    project: string;
    task: string;
    state: string;
    artifactDir: string | null;
    action: 'keep' | 'remove';
    reason: PruneReason;
    files: number;
    bytes: number;
}

export interface PruneReport {
    dryRun: boolean;
    keepDays: number;
    keepPerTask: number;
    /** ISO timestamp before which runs are old enough to prune. */
    cutoff: string;
    removedRuns: number;
    keptRuns: number;
    removedFolders: number;
    removedFiles: number;
    removedBytes: number;
    vacuumed: boolean;
    runs: PruneRunDecision[];
}

export interface BackupOptions {
    /** Open database handle; otherwise `dbPath` (or the default database) is opened for the snapshot. */
    DB?: Database;
    dbPath?: string;
    /** Global Akoso config directory to include as `config/` in the archive. */
    configDir: string;
    /** Archive path, or an existing directory for a timestamped archive name. Default `<data>/backups/akoso-backup-<time>.tar.gz`. */
    outPath?: string;
    /** Base data directory for the default archive location. Default shared `dataDir()`. */
    dataDir?: string;
    /** Clock (tests). */
    now?: () => number | Date;
}

export interface BackupResult {
    path: string;
    sizeBytes: number;
    dbBytes: number;
    configFiles: number;
    createdAt: string;
}

export interface RestoreServiceCheck {
    running?: () => string[];
}

export interface RestoreOptions {
    archive: string;
    dbPath: string;
    configDir: string;
    /** Directory with ui/supervisor pid files. Default shared `stateDir()`. */
    stateDir?: string;
    /** Preview rows to check for live pids. */
    previews?: PreviewRepository;
    /** Extra running service labels (for example previews checked by the CLI). */
    extraServices?: string[];
    /** Optional service check/callback or explicit labels, used by callers/tests. */
    services?: string[] | (() => string[]) | RestoreServiceCheck;
    /** Set false to skip the running-service refusal (tools/tests only). Default true. */
    checkServices?: boolean;
}

export interface RestoreResult {
    archive: string;
    dbPath: string;
    configDir: string;
    dbBytes: number;
    configFiles: number;
}

export interface RunningServicesOptions {
    stateDir?: string;
    previews?: PreviewRepository;
}

export interface ServiceLock {
    service: string;
    pid: number;
    path: string;
    release(): void;
}

export interface MaintenanceDefaults {
    DB?: Database;
    dbPath?: string;
    runsRoot?: string;
    configDir?: string;
    stateDir?: string;
    now?: () => number | Date;
}

export interface MaintenanceService {
    prune(options: PruneOptions): PruneReport;
    backup(options: BackupOptions): BackupResult;
    restore(options: RestoreOptions): RestoreResult;
}
