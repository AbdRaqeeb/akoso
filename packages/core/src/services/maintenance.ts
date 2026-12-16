/**
 * Retention maintenance: prune old run artifacts, take consistent backups
 * (SQLite VACUUM INTO + a tar of the config directory), restore them only
 * while no Akoso service is running, and the pid files that track services.
 */

import {
    chmodSync,
    copyFileSync,
    cpSync,
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { openDb } from '@akoso/db';
import { appError, dataDir, stateDir as defaultStateDir, expand, pidAlive, runSync, slug } from '@akoso/shared';
import { newMaintenanceRepository } from '../repositories/maintenance';
import { newRunRepository } from '../repositories/run';
import type {
    BackupOptions,
    BackupResult,
    MaintenanceDefaults,
    MaintenanceService,
    PruneOptions,
    PruneReason,
    PruneReport,
    PruneRunDecision,
    RestoreOptions,
    RestoreResult,
    RunningServicesOptions,
    ServiceLock,
} from '../types/maintenance';
import { ACTIVE_STATES } from './pipeline';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_KEEP_DAYS = 30;
const DEFAULT_KEEP_PER_TASK = 3;
const SERVICE_ERROR = 'maintenance/service-running';

function clockMs(now?: () => number | Date): number {
    const value = now ? now() : Date.now();
    return value instanceof Date ? value.getTime() : value;
}

function normalizeKeepDays(value: number | undefined): number {
    if (value === undefined || !Number.isFinite(value) || value < 0) return DEFAULT_KEEP_DAYS;
    return value;
}

function normalizeKeepPerTask(value: number | undefined): number {
    if (value === undefined || !Number.isFinite(value) || value < 0) return DEFAULT_KEEP_PER_TASK;
    return Math.floor(value);
}

function isTerminalState(state: string): boolean {
    // `waiting`, `built` and `passed` still belong to a live task and must survive.
    return ['merged', 'needs-human', 'failed', 'stopped', 'done'].includes(state);
}

function isProtectedState(state: string, activeStates: string[] | undefined): boolean {
    if (activeStates) return activeStates.includes(state);
    return ACTIVE_STATES.includes(state as never) || !isTerminalState(state);
}

function measureTree(path: string): { files: number; bytes: number } {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) return { files: 1, bytes: stat.size };
    if (!stat.isDirectory()) return { files: 1, bytes: stat.size };
    let files = 0;
    let bytes = 0;
    for (const entry of readdirSync(path, { withFileTypes: true })) {
        const child = join(path, entry.name);
        if (entry.isDirectory()) {
            const inner = measureTree(child);
            files += inner.files;
            bytes += inner.bytes;
        } else {
            const childStat = lstatSync(child);
            files++;
            bytes += childStat.size;
        }
    }
    return { files, bytes };
}

function countFiles(path: string): number {
    if (!existsSync(path)) return 0;
    let count = 0;
    for (const entry of readdirSync(path, { withFileTypes: true })) {
        if (entry.isDirectory()) count += countFiles(join(path, entry.name));
        else count++;
    }
    return count;
}

function safeArtifactDir(runId: number, path: string): boolean {
    const target = resolve(path);
    const parent = dirname(target);
    if (parent === target) return false;
    return basename(target) === String(runId) && path.split(/[\\/]/).length > 2;
}

/** Delete old run artifact folders; never touch active/non-terminal, recent, latest or keep-last runs. */
export function pruneRuns(options: PruneOptions): PruneReport {
    const db = options.DB;
    const repo = newMaintenanceRepository({ DB: db });
    const runs = newRunRepository({ DB: db }).listAll();
    const keepDays = normalizeKeepDays(options.keepDays);
    const keepPerTask = normalizeKeepPerTask(options.keepPerTask);
    const nowMs = clockMs(options.now);
    const cutoffMs = nowMs - keepDays * DAY_MS;
    const dryRun = options.dryRun === true;
    const runsRoot = options.runsRoot ? expand(options.runsRoot) : join(dataDir(), 'runs');

    const byTask = new Map<string, typeof runs>();
    for (const run of runs) {
        const key = `${run.project}\u0000${run.task}`;
        const group = byTask.get(key) ?? [];
        group.push(run);
        byTask.set(key, group);
    }
    const keepIndex = new Map<number, number>();
    for (const group of byTask.values()) {
        group.sort((a, b) => b.id - a.id);
        for (let index = 0; index < Math.max(1, keepPerTask); index++) {
            const run = group[index];
            if (run) keepIndex.set(run.id, index);
        }
    }

    const decisions: PruneRunDecision[] = [];
    let removedRuns = 0;
    let keptRuns = 0;
    let removedFolders = 0;
    let removedFiles = 0;
    let removedBytes = 0;

    const ordered = [...runs].sort((a, b) => a.id - b.id);
    for (const run of ordered) {
        const artifactDir = run.artifactDir ? expand(run.artifactDir) : null;
        const candidate = artifactDir ?? join(runsRoot, run.project, slug(run.task), String(run.id));
        let action: 'keep' | 'remove' = 'keep';
        let reason: PruneReason = 'recent';
        let files = 0;
        let bytes = 0;

        const keptIndex = keepIndex.get(run.id);
        const lastTouched = Date.parse(run.finishedAt ?? run.updatedAt ?? run.startedAt ?? '');
        if (keptIndex !== undefined) {
            reason = keptIndex === 0 ? 'latest' : 'keep-last';
        } else if (isProtectedState(run.state, options.activeStates)) {
            reason = 'active';
        } else if (Number.isNaN(lastTouched)) {
            reason = 'recent';
        } else if (lastTouched >= cutoffMs) {
            reason = 'recent';
        } else if (!safeArtifactDir(run.id, candidate) || (artifactDir !== null && !existsSync(artifactDir))) {
            if (artifactDir !== null && !existsSync(artifactDir)) {
                reason = 'missing';
            } else if (!safeArtifactDir(run.id, candidate)) {
                reason = 'unsafe-path';
            } else {
                reason = 'missing';
            }
        } else if (!existsSync(candidate)) {
            reason = 'missing';
        } else {
            const stat = lstatSync(candidate);
            if (!stat.isDirectory() || stat.isSymbolicLink()) {
                reason = 'unsafe-path';
            } else {
                const measured = measureTree(candidate);
                files = measured.files;
                bytes = measured.bytes;
                action = 'remove';
                reason = 'old';
            }
        }

        if (action === 'remove') {
            if (!dryRun) {
                try {
                    rmSync(candidate, { recursive: true, force: true });
                } catch {
                    action = 'keep';
                    reason = 'unsafe-path';
                    files = 0;
                    bytes = 0;
                    decisions.push({
                        runId: run.id,
                        project: run.project,
                        task: run.task,
                        state: run.state,
                        artifactDir: run.artifactDir,
                        action,
                        reason,
                        files: 0,
                        bytes: 0,
                    });
                    keptRuns++;
                    continue;
                }
            }
            removedRuns++;
            removedFolders++;
            removedFiles += files;
            removedBytes += bytes;
        } else {
            keptRuns++;
        }
        decisions.push({
            runId: run.id,
            project: run.project,
            task: run.task,
            state: run.state,
            artifactDir: run.artifactDir,
            action,
            reason,
            files,
            bytes,
        });
    }

    let vacuumed = false;
    if (!dryRun && options.vacuum !== false) {
        repo.vacuum();
        vacuumed = true;
    }

    return {
        dryRun,
        keepDays,
        keepPerTask,
        cutoff: new Date(cutoffMs).toISOString(),
        removedRuns,
        keptRuns,
        removedFolders,
        removedFiles,
        removedBytes,
        vacuumed,
        runs: decisions,
    };
}

export const pruneArtifacts = pruneRuns;

function parsePid(text: string): number | null {
    const trimmed = text.trim();
    if (!trimmed) return null;
    try {
        if (trimmed.startsWith('{')) {
            const value = JSON.parse(trimmed) as { pid?: unknown };
            const pid = Number(value.pid);
            return Number.isInteger(pid) && pid > 0 ? pid : null;
        }
    } catch {
        return null;
    }
    const pid = Number(trimmed.split(/\s+/)[0]);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
}

export function serviceLockPath(service: string, dir: string = defaultStateDir()): string {
    return join(dir, `${service}.pid`);
}

/** Claim a service name with a pid file; release it on clean shutdown. */
export function acquireServiceLock(service: string, options: { dir?: string } = {}): ServiceLock {
    const dir = options.dir ?? defaultStateDir();
    mkdirSync(dir, { recursive: true });
    const path = serviceLockPath(service, dir);
    writeFileSync(path, `${process.pid}\n`, { mode: 0o600 });
    try {
        chmodSync(path, 0o600);
    } catch {
        // Windows uses ACLs, not POSIX modes.
    }
    let released = false;
    return {
        service,
        pid: process.pid,
        path,
        release() {
            if (released) return;
            released = true;
            try {
                if (parsePid(readFileSync(path, 'utf8')) !== process.pid) return;
                rmSync(path, { force: true });
            } catch {
                // already gone
            }
        },
    };
}

/** Live services from pid files in the state directory and (optionally) live preview pids. */
export function runningServiceNames(options: RunningServicesOptions = {}): string[] {
    const dir = options.stateDir ?? defaultStateDir();
    const names: string[] = [];
    if (existsSync(dir)) {
        let entries: string[] = [];
        try {
            entries = readdirSync(dir);
        } catch {
            entries = [];
        }
        for (const entry of entries.sort()) {
            if (!/\.(pid|lock)$/i.test(entry)) continue;
            const path = join(dir, entry);
            let pid: number | null = null;
            try {
                if (!lstatSync(path).isFile()) continue;
                pid = parsePid(readFileSync(path, 'utf8'));
            } catch {
                continue;
            }
            const service = entry.replace(/\.(pid|lock)$/i, '');
            if (pid !== null && pidAlive(pid)) {
                names.push(`${service} (pid ${pid})`);
            } else if (pid !== null) {
                // A pid file left by a crash or reboot: ignore and tidy it up.
                try {
                    rmSync(path, { force: true });
                } catch {
                    // best effort
                }
            }
        }
    }
    if (options.previews) {
        for (const preview of options.previews.list()) {
            if (preview.pid && pidAlive(preview.pid)) {
                names.push(`preview ${preview.project} (pid ${preview.pid})`);
            }
        }
    }
    return [...new Set(names)];
}

function extraServiceNames(services: RestoreOptions['services']): string[] {
    if (!services) return [];
    if (Array.isArray(services)) return [...services];
    if (typeof services === 'function') return [...services()];
    if (typeof services === 'object' && typeof services.running === 'function') return [...services.running()];
    return [];
}

export function assertNoRunningServices(names: string[]): void {
    const unique = [...new Set(names.filter(Boolean))];
    if (!unique.length) return;
    throw appError(
        SERVICE_ERROR,
        `Akoso services are running: ${unique.join(', ')}. Stop \`akoso ui\`, \`akoso supervise\` and any preview servers before restoring.`
    );
}

function replaceDbAndConfig(input: {
    snapshotDb: string;
    extractedConfig: string;
    dbPath: string;
    configDir: string;
}): { dbBytes: number; configFiles: number } {
    const { snapshotDb, extractedConfig, dbPath, configDir } = input;
    const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    mkdirSync(dirname(dbPath), { recursive: true });
    mkdirSync(dirname(configDir), { recursive: true });

    const newConfig = join(dirname(configDir), `.akoso-restore-config-${suffix}`);
    const oldConfig = join(dirname(configDir), `.akoso-restore-old-config-${suffix}`);
    cpSync(extractedConfig, newConfig, { recursive: true });

    // Windows keeps config and data in the same folder, so the database can
    // live inside the config directory. In that case replace the folder and
    // put the consistent snapshot at the database's relative path.
    const rel = relative(resolve(configDir), resolve(dbPath));
    const nestedDb = rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
    if (nestedDb) {
        const targetInNew = join(newConfig, rel);
        mkdirSync(dirname(targetInNew), { recursive: true });
        copyFileSync(snapshotDb, targetInNew);
        try {
            chmodSync(targetInNew, 0o600);
        } catch {
            // Windows
        }
        rmSync(`${targetInNew}-wal`, { force: true });
        rmSync(`${targetInNew}-shm`, { force: true });
        let movedOldConfig = false;
        let placedNewConfig = false;
        try {
            if (existsSync(configDir)) {
                renameSync(configDir, oldConfig);
                movedOldConfig = true;
            }
            renameSync(newConfig, configDir);
            placedNewConfig = true;
        } catch (error) {
            try {
                if (placedNewConfig) rmSync(configDir, { recursive: true, force: true });
                if (movedOldConfig) renameSync(oldConfig, configDir);
            } catch {
                // keep original error
            }
            rmSync(newConfig, { recursive: true, force: true });
            throw appError(
                'maintenance/restore-failed',
                `could not replace the database/config: ${error instanceof Error ? error.message : String(error)}`
            );
        }
        rmSync(oldConfig, { recursive: true, force: true });
        return { dbBytes: statSync(snapshotDb).size, configFiles: countFiles(configDir) };
    }

    const newDb = join(dirname(dbPath), `.akoso-restore-db-${suffix}`);
    const oldDb = join(dirname(dbPath), `.akoso-restore-old-db-${suffix}`);
    copyFileSync(snapshotDb, newDb);
    try {
        chmodSync(newDb, 0o600);
    } catch {
        // Windows
    }

    let movedOldDb = false;
    let placedNewDb = false;
    let movedOldConfig = false;
    let placedNewConfig = false;
    try {
        if (existsSync(dbPath)) {
            renameSync(dbPath, oldDb);
            movedOldDb = true;
        }
        for (const sidecar of [`${dbPath}-wal`, `${dbPath}-shm`]) {
            rmSync(sidecar, { force: true });
        }
        renameSync(newDb, dbPath);
        placedNewDb = true;
        if (existsSync(configDir)) {
            renameSync(configDir, oldConfig);
            movedOldConfig = true;
        }
        renameSync(newConfig, configDir);
        placedNewConfig = true;
    } catch (error) {
        try {
            if (placedNewDb) rmSync(dbPath, { force: true });
            if (movedOldDb) renameSync(oldDb, dbPath);
        } catch {
            // keep original error
        }
        try {
            if (placedNewConfig) rmSync(configDir, { recursive: true, force: true });
            if (movedOldConfig) renameSync(oldConfig, configDir);
        } catch {
            // keep original error
        }
        rmSync(newDb, { force: true });
        rmSync(newConfig, { recursive: true, force: true });
        throw appError(
            'maintenance/restore-failed',
            `could not replace the database/config: ${error instanceof Error ? error.message : String(error)}`
        );
    }
    rmSync(oldDb, { recursive: true, force: true });
    rmSync(oldConfig, { recursive: true, force: true });
    return { dbBytes: statSync(snapshotDb).size, configFiles: countFiles(extractedConfig) };
}

/** Consistent SQLite snapshot (VACUUM INTO) plus a tar.gz of the config directory. */
export function backupArchive(options: BackupOptions): BackupResult {
    const createdAt = new Date(clockMs(options.now)).toISOString();
    const stamp = createdAt.replace(/[:.]/g, '-');
    const defaultName = `akoso-backup-${stamp}.tar.gz`;
    const baseData = options.dataDir ? expand(options.dataDir) : dataDir();
    let outPath: string;
    if (!options.outPath) {
        outPath = join(baseData, 'backups', defaultName);
    } else {
        const expanded = expand(options.outPath);
        const isDir =
            options.outPath.endsWith('/') ||
            options.outPath.endsWith('\\') ||
            (existsSync(expanded) && statSync(expanded).isDirectory());
        outPath = isDir ? join(expanded, defaultName) : expanded;
    }
    mkdirSync(dirname(outPath), { recursive: true });

    const configDirPath = expand(options.configDir);
    const configExists = existsSync(configDirPath) && statSync(configDirPath).isDirectory();
    const ownedDb = options.DB ? undefined : openDb(options.dbPath);
    const db = options.DB ?? ownedDb;
    if (!db) throw appError('maintenance/backup-failed', 'no database to back up');
    const stage = mkdtempSync(join(tmpdir(), 'akoso-backup-'));
    const tempArchive = join(
        dirname(outPath),
        `.tmp-akoso-backup-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.tar.gz`
    );
    try {
        const snapshot = join(stage, 'akoso.db');
        newMaintenanceRepository({ DB: db }).vacuumInto(snapshot);
        try {
            chmodSync(snapshot, 0o600);
        } catch {
            // Windows
        }
        const configStage = join(stage, 'config');
        mkdirSync(configStage, { recursive: true });
        if (configExists) cpSync(configDirPath, configStage, { recursive: true });
        writeFileSync(
            join(stage, 'manifest.json'),
            `${JSON.stringify({ format: 1, createdAt, database: 'akoso.db', config: 'config' }, null, 2)}\n`
        );
        const result = runSync(['tar', '-czf', tempArchive, '-C', stage, '.'], { timeoutMs: 120_000 });
        if (result.code !== 0) {
            throw appError(
                'maintenance/backup-failed',
                `could not create backup archive: ${result.stderr.trim() || result.stdout.trim() || `tar exit ${result.code}`}`
            );
        }
        if (!existsSync(tempArchive)) {
            throw appError('maintenance/backup-failed', 'tar finished without creating the backup archive');
        }
        renameSync(tempArchive, outPath);
        try {
            chmodSync(outPath, 0o600);
        } catch {
            // Windows
        }
        return {
            path: outPath,
            sizeBytes: statSync(outPath).size,
            dbBytes: statSync(snapshot).size,
            configFiles: countFiles(configStage),
            createdAt,
        };
    } finally {
        if (ownedDb) ownedDb.close(true);
        rmSync(stage, { recursive: true, force: true });
        rmSync(tempArchive, { force: true });
    }
}

/** Restore a backup archive, refusing while any service lock or preview is alive. */
export function restoreArchive(options: RestoreOptions): RestoreResult {
    const archivePath = expand(options.archive);
    if (!existsSync(archivePath) || !statSync(archivePath).isFile()) {
        throw appError('maintenance/restore-failed', `backup archive not found: ${archivePath}`);
    }
    if (options.checkServices !== false) {
        const names = [
            ...runningServiceNames({ stateDir: options.stateDir, previews: options.previews }),
            ...(options.extraServices ?? []),
            ...extraServiceNames(options.services),
        ];
        assertNoRunningServices(names);
    }
    const dbPath = expand(options.dbPath);
    const configDir = expand(options.configDir);
    const extractDir = mkdtempSync(join(tmpdir(), 'akoso-restore-'));
    try {
        const extracted = runSync(['tar', '-xzf', archivePath, '-C', extractDir], { timeoutMs: 120_000 });
        if (extracted.code !== 0) {
            throw appError(
                'maintenance/restore-failed',
                `could not read backup archive ${archivePath}: ${extracted.stderr.trim() || extracted.stdout.trim() || `tar exit ${extracted.code}`}`
            );
        }
        const snapshot = join(extractDir, 'akoso.db');
        const extractedConfig = join(extractDir, 'config');
        if (!existsSync(snapshot) || !statSync(snapshot).isFile()) {
            throw appError('maintenance/restore-failed', 'backup archive is missing akoso.db');
        }
        if (!existsSync(extractedConfig) || !statSync(extractedConfig).isDirectory()) {
            throw appError('maintenance/restore-failed', 'backup archive is missing config/');
        }
        let dbHandle: ReturnType<typeof openDb> | undefined;
        try {
            dbHandle = openDb(snapshot);
            const report = newMaintenanceRepository({ DB: dbHandle }).integrityCheck();
            if (!report.includes('ok')) {
                throw new Error(report.slice(0, 3).join('; ') || 'integrity check failed');
            }
        } catch (error) {
            if (error instanceof Error && error.name === 'AppError') throw error;
            throw appError(
                'maintenance/restore-failed',
                `backup database is not a valid Akoso database: ${error instanceof Error ? error.message : String(error)}`
            );
        } finally {
            dbHandle?.close(true);
        }
        const restored = replaceDbAndConfig({ snapshotDb: snapshot, extractedConfig, dbPath, configDir });
        return {
            archive: archivePath,
            dbPath,
            configDir,
            dbBytes: restored.dbBytes,
            configFiles: restored.configFiles,
        };
    } finally {
        rmSync(extractDir, { recursive: true, force: true });
    }
}

/** Build a maintenance service, optionally with default database/config options bound. */
export function newMaintenanceService(defaults: MaintenanceDefaults = {}): MaintenanceService {
    return {
        prune(options) {
            return pruneRuns({ ...defaults, ...options } as PruneOptions);
        },
        backup(options) {
            return backupArchive({ ...defaults, ...options } as BackupOptions);
        },
        restore(options) {
            return restoreArchive(options);
        },
    };
}

export { backupArchive as backup, pruneRuns as prune, restoreArchive as restore };
