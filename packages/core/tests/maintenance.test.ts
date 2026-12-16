import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Database, openDb } from '@akoso/db';
import { isAppError, nowIso, runSync } from '@akoso/shared';
import {
    acquireServiceLock,
    backupArchive,
    createRepositories,
    newMaintenanceRepository,
    pruneRuns,
    restoreArchive,
    runningServiceNames,
    serviceLockPath,
} from '../src';

let root: string;
let saved: NodeJS.ProcessEnv;
let db: Database;
let runsRoot: string;
let configDir: string;
let stateDir: string;

const OLD = '2024-01-01T00:00:00+00:00';
const RECENT = '2026-12-15T00:00:00+00:00';
const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);

function addProject(name: string): void {
    const now = nowIso();
    db.run('INSERT INTO projects (name, path, created_at, updated_at) VALUES (?, ?, ?, ?)', [
        name,
        join(root, name),
        now,
        now,
    ]);
}

function addRun(input: {
    id: number;
    project: string;
    task: string;
    state: string;
    updatedAt?: string;
    finishedAt?: string | null;
    artifactDir?: string | null;
}): string {
    const dir = join(runsRoot, input.project, input.task, String(input.id));
    if (input.artifactDir !== null) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'events.ndjson'), `${input.id}\n`);
        writeFileSync(join(dir, 'builder.log'), 'log\n');
    }
    const artifactDir = input.artifactDir === undefined ? dir : input.artifactDir;
    const updatedAt = input.updatedAt ?? OLD;
    db.run(
        `INSERT INTO runs (id, project, task, state, artifact_dir, started_at, updated_at, finished_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            input.id,
            input.project,
            input.task,
            input.state,
            artifactDir,
            updatedAt,
            updatedAt,
            input.finishedAt ?? updatedAt,
        ]
    );
    return dir;
}

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-maint-'));
    saved = { ...process.env };
    process.env.XDG_CONFIG_HOME = join(root, 'config-home');
    process.env.XDG_DATA_HOME = join(root, 'data-home');
    process.env.XDG_STATE_HOME = join(root, 'state-home');
    process.env.LOCALAPPDATA = join(root, 'local');
    runsRoot = join(root, 'runs');
    configDir = join(root, 'config');
    stateDir = join(root, 'state');
    db = openDb(join(root, 'a.db'));
    mkdirSync(configDir, { recursive: true });
    addProject('app');
});

afterEach(() => {
    db.close(true);
    process.env = saved;
    rmSync(root, { recursive: true, force: true });
});

describe('prune', () => {
    test('keeps latest/keep-last/active/recent folders, dry-run changes nothing, real prune removes old folders and vacuums', () => {
        // T-1: four old runs; keep_last_per_task=2 keeps ids 4 (latest) and 3.
        const r1 = addRun({ id: 1, project: 'app', task: 'T-1', state: 'merged' });
        const r2 = addRun({ id: 2, project: 'app', task: 'T-1', state: 'merged' });
        const r3 = addRun({ id: 3, project: 'app', task: 'T-1', state: 'failed' });
        const r4 = addRun({ id: 4, project: 'app', task: 'T-1', state: 'merged' });
        // T-2: only old run (latest) survives.
        const r5 = addRun({ id: 5, project: 'app', task: 'T-2', state: 'needs-human' });
        // T-3: four recent runs; the third-oldest survives by age (newest two are latest/keep-last).
        const r6 = addRun({
            id: 6,
            project: 'app',
            task: 'T-3',
            state: 'merged',
            updatedAt: RECENT,
            finishedAt: RECENT,
        });
        addRun({ id: 14, project: 'app', task: 'T-3', state: 'merged', updatedAt: RECENT, finishedAt: RECENT });
        addRun({ id: 15, project: 'app', task: 'T-3', state: 'merged', updatedAt: RECENT, finishedAt: RECENT });
        // T-4: old active (waiting) non-latest survives; ids 17 and 9 are newer.
        const r8 = addRun({ id: 8, project: 'app', task: 'T-4', state: 'waiting' });
        addRun({ id: 9, project: 'app', task: 'T-4', state: 'merged' });
        addRun({ id: 17, project: 'app', task: 'T-4', state: 'merged' });
        // T-5: old run outside keep_last_per_task and terminal gets removed.
        const r10 = addRun({ id: 10, project: 'app', task: 'T-5', state: 'stopped' });
        addRun({ id: 11, project: 'app', task: 'T-5', state: 'merged' });
        addRun({ id: 16, project: 'app', task: 'T-5', state: 'merged' });
        // A run row with a missing folder and one with null artifactDir are kept conservatively.
        addRun({ id: 12, project: 'app', task: 'T-6', state: 'merged', artifactDir: null });
        addRun({
            id: 13,
            project: 'app',
            task: 'T-6',
            state: 'merged',
            artifactDir: join(root, 'gone', '13'),
        });
        const unknown = join(runsRoot, 'app', 'unknown-folder');
        mkdirSync(unknown, { recursive: true });
        writeFileSync(join(unknown, 'leave-me.txt'), 'x');

        const dry = pruneRuns({
            DB: db,
            runsRoot,
            keepDays: 30,
            keepPerTask: 2,
            dryRun: true,
            now: () => NOW,
        });
        expect(dry.dryRun).toBe(true);
        expect(dry.vacuumed).toBe(false);
        expect(dry.removedRuns).toBe(3);
        expect(dry.removedFolders).toBe(3);
        expect(dry.removedFiles).toBe(6);
        expect(dry.removedBytes).toBeGreaterThan(0);
        expect(dry.runs.find((r) => r.runId === 4)?.reason).toBe('latest');
        expect(dry.runs.find((r) => r.runId === 3)?.reason).toBe('keep-last');
        expect(dry.runs.find((r) => r.runId === 8)?.reason).toBe('active');
        expect(dry.runs.find((r) => r.runId === 6)?.reason).toBe('recent');
        expect(dry.runs.find((r) => r.runId === 2)?.action).toBe('remove');
        for (const path of [r1, r4, r8, unknown]) expect(existsSync(path)).toBe(true);

        const report = pruneRuns({
            DB: db,
            runsRoot,
            keepDays: 30,
            keepPerTask: 2,
            now: () => NOW,
        });
        expect(report.dryRun).toBe(false);
        expect(report.vacuumed).toBe(true);
        expect(report.removedRuns).toBe(3);
        for (const path of [r1, r2, r10]) expect(existsSync(path)).toBe(false);
        for (const path of [r3, r4, r5, r6, r8, unknown]) expect(existsSync(path)).toBe(true);
        expect(readFileSync(join(unknown, 'leave-me.txt'), 'utf8')).toBe('x');
        // Run rows stay for history; the DB is readable after VACUUM.
        expect((db.query('SELECT COUNT(*) AS n FROM runs').get() as { n: number }).n).toBe(16);
        expect(newMaintenanceRepository({ DB: db }).integrityCheck()).toEqual(['ok']);
    });

    test('clamps invalid retention and respects custom active states', () => {
        const dir = addRun({ id: 1, project: 'app', task: 'T-1', state: 'custom' });
        addRun({ id: 2, project: 'app', task: 'T-1', state: 'merged' });
        const report = pruneRuns({
            DB: db,
            runsRoot,
            keepDays: 0,
            keepPerTask: 0,
            activeStates: ['custom'],
            now: () => NOW,
        });
        expect(report.runs.find((r) => r.runId === 1)).toMatchObject({ action: 'keep', reason: 'active' });
        expect(existsSync(dir)).toBe(true);
        expect(report.runs.find((r) => r.runId === 2)?.reason).toBe('latest');
    });
});

describe('service locks', () => {
    test('acquires/releases pid files and cleans stale locks', () => {
        const lock = acquireServiceLock('ui', { dir: stateDir });
        expect(existsSync(serviceLockPath('ui', stateDir))).toBe(true);
        expect(runningServiceNames({ stateDir }).some((name) => name.startsWith('ui'))).toBe(true);
        lock.release();
        expect(existsSync(serviceLockPath('ui', stateDir))).toBe(false);
        lock.release();
        expect(runningServiceNames({ stateDir })).toEqual([]);

        mkdirSync(stateDir, { recursive: true });
        writeFileSync(serviceLockPath('supervisor', stateDir), '999999\n');
        expect(runningServiceNames({ stateDir })).toEqual([]);
        expect(existsSync(serviceLockPath('supervisor', stateDir))).toBe(false);
    });
});

describe('backup and restore', () => {
    const seedData = () => {
        const now = nowIso();
        db.run(
            "INSERT INTO issues (project, key, title, created_at, updated_at) VALUES ('app', 'T-1', 'Keep me', ?, ?)",
            [now, now]
        );
        db.run(
            "INSERT INTO runs (project, task, state, started_at, updated_at, finished_at) VALUES ('app', 'T-1', 'merged', ?, ?, ?)",
            [now, now, now]
        );
    };

    test('roundtrip restores database rows and config files; corrupt/missing archives fail clearly', () => {
        seedData();
        writeFileSync(join(configDir, 'settings.json'), '{"retention":{"runs_days":7}}\n');
        writeFileSync(join(configDir, 'ui-token'), 'secret\n');
        mkdirSync(join(configDir, 'nested'), { recursive: true });
        writeFileSync(join(configDir, 'nested', 'a.txt'), 'hello\n');
        const archive = join(root, 'backups', 'my-backup.tar.gz');
        const made = backupArchive({
            DB: db,
            configDir,
            outPath: archive,
            now: () => Date.UTC(2026, 11, 16, 0, 0, 0),
        });
        expect(made.path).toBe(archive);
        expect(existsSync(archive)).toBe(true);
        expect(made.sizeBytes).toBeGreaterThan(0);
        expect(made.configFiles).toBe(3);

        // Change the live data and config after the backup.
        db.run(
            "INSERT INTO issues (project, key, title, created_at, updated_at) VALUES ('app', 'T-2', 'Added later', 'x', 'x')"
        );
        writeFileSync(join(configDir, 'settings.json'), '{"changed":true}\n');
        rmSync(join(configDir, 'ui-token'));
        writeFileSync(join(configDir, 'extra.txt'), 'new\n');

        db.close(true);
        const restored = restoreArchive({ archive, dbPath: join(root, 'a.db'), configDir, stateDir });
        expect(restored.dbPath).toBe(join(root, 'a.db'));
        expect(restored.configFiles).toBe(3);
        db = openDb(join(root, 'a.db'));
        const keys = (db.query('SELECT key FROM issues ORDER BY key').all() as { key: string }[]).map((r) => r.key);
        expect(keys).toEqual(['T-1']);
        expect((db.query('SELECT COUNT(*) AS n FROM runs').get() as { n: number }).n).toBe(1);
        expect(readFileSync(join(configDir, 'settings.json'), 'utf8')).toContain('"runs_days":7');
        expect(readFileSync(join(configDir, 'ui-token'), 'utf8')).toBe('secret\n');
        expect(readFileSync(join(configDir, 'nested', 'a.txt'), 'utf8')).toBe('hello\n');
        expect(existsSync(join(configDir, 'extra.txt'))).toBe(false);

        expect(() =>
            restoreArchive({ archive: join(root, 'missing.tar.gz'), dbPath: join(root, 'a.db'), configDir })
        ).toThrow(/backup archive not found/);
        const corrupt = join(root, 'corrupt.tar.gz');
        writeFileSync(corrupt, 'not a tar archive\n');
        try {
            restoreArchive({ archive: corrupt, dbPath: join(root, 'a.db'), configDir });
            throw new Error('expected restore to fail');
        } catch (error) {
            expect(isAppError(error, 'maintenance/restore-failed')).toBe(true);
            expect(String((error as Error).message)).toMatch(/could not read backup archive/);
        }
    });

    test('refuses while a service lock or preview pid is alive and allows stale pid files', () => {
        seedData();
        writeFileSync(join(configDir, 'note.txt'), 'backup\n');
        const archive = join(root, 'backup.tar.gz');
        backupArchive({ DB: db, configDir, outPath: archive });
        writeFileSync(join(configDir, 'note.txt'), 'changed\n');

        mkdirSync(stateDir, { recursive: true });
        writeFileSync(serviceLockPath('ui', stateDir), `${process.pid}\n`);
        try {
            restoreArchive({ archive, dbPath: join(root, 'a.db'), configDir, stateDir });
            throw new Error('expected refusal');
        } catch (error) {
            expect(isAppError(error, 'maintenance/service-running')).toBe(true);
            expect(String((error as Error).message)).toContain('ui');
        }
        expect(readFileSync(join(configDir, 'note.txt'), 'utf8')).toBe('changed\n');

        // A live preview row is also a running service.
        rmSync(serviceLockPath('ui', stateDir));
        const previews = createRepositories(db).preview;
        previews.save({
            project: 'app',
            pid: process.pid,
            port: 3000,
            command: 'bun dev',
            url: 'http://localhost:3000',
            cwd: root,
            status: 'running',
            error: null,
            logPath: join(root, 'preview.log'),
            startedAt: nowIso(),
        });
        try {
            restoreArchive({ archive, dbPath: join(root, 'a.db'), configDir, stateDir, previews });
            throw new Error('expected preview refusal');
        } catch (error) {
            expect(isAppError(error, 'maintenance/service-running')).toBe(true);
            expect(String((error as Error).message)).toContain('preview app');
        }
        previews.remove('app');

        // Stale pid file is ignored and removed.
        db.close(true);
        writeFileSync(serviceLockPath('supervisor', stateDir), '999999\n');
        restoreArchive({ archive, dbPath: join(root, 'a.db'), configDir, stateDir });
        db = openDb(join(root, 'a.db'));
        expect(readFileSync(join(configDir, 'note.txt'), 'utf8')).toBe('backup\n');
        expect(existsSync(serviceLockPath('supervisor', stateDir))).toBe(false);
    });

    test('backup with no config directory still produces a restorable archive', () => {
        seedData();
        const archive = join(root, 'empty-config.tar.gz');
        const made = backupArchive({ DB: db, configDir: join(root, 'no-config'), outPath: archive });
        expect(made.configFiles).toBe(0);
        const listing = runSync(['tar', '-tzf', archive]);
        expect(listing.code).toBe(0);
        expect(listing.stdout).toContain('akoso.db');
        expect(listing.stdout).toContain('config');
        db.close(true);
        restoreArchive({ archive, dbPath: join(root, 'a.db'), configDir, stateDir });
        db = openDb(join(root, 'a.db'));
        expect((db.query('SELECT COUNT(*) AS n FROM issues').get() as { n: number }).n).toBe(1);
    });

    test('restores when the database lives inside the config directory (Windows layout)', () => {
        const winRoot = join(root, 'win-root');
        mkdirSync(winRoot, { recursive: true });
        const winDbPath = join(winRoot, 'akoso.db');
        const initial = openDb(winDbPath);
        initial.run("INSERT INTO projects (name, path, created_at, updated_at) VALUES ('app', ?, 'x', 'x')", [winRoot]);
        initial.run(
            "INSERT INTO issues (project, key, title, created_at, updated_at) VALUES ('app', 'T-1', 'kept', 'x', 'x')"
        );
        initial.close(true);
        writeFileSync(join(winRoot, 'settings.json'), '{"original":true}\n');
        const archive = join(root, 'win-backup.tar.gz');
        backupArchive({ dbPath: winDbPath, configDir: winRoot, outPath: archive });

        const mutate = openDb(winDbPath);
        mutate.run("DELETE FROM issues WHERE project = 'app' AND key = 'T-1'");
        mutate.close(true);
        writeFileSync(join(winRoot, 'settings.json'), '{"changed":true}\n');

        restoreArchive({ archive, dbPath: winDbPath, configDir: winRoot, stateDir });
        const after = openDb(winDbPath);
        expect(after.query("SELECT title FROM issues WHERE project = 'app' AND key = 'T-1'").get()).toEqual({
            title: 'kept',
        });
        after.close(true);
        expect(readFileSync(join(winRoot, 'settings.json'), 'utf8')).toBe('{"original":true}\n');
    });
});
