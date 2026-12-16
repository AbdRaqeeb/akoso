import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '@akoso/db';
import { nowIso } from '@akoso/shared';

let root: string;
let env: Record<string, string>;
let dbFile: string;
let runsRoot: string;
let configDir: string;
let stateDir: string;
const main = join(import.meta.dir, '..', 'src', 'main.ts');

beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-maint-cli-'));
    dbFile = join(root, 'cli.db');
    const windows = process.platform === 'win32';
    const local = join(root, 'local', 'akoso');
    configDir = windows ? local : join(root, 'config', 'akoso');
    stateDir = windows ? local : join(root, 'state', 'akoso');
    runsRoot = windows ? join(local, 'runs') : join(root, 'data', 'akoso', 'runs');
    env = {
        ...(process.env as Record<string, string>),
        XDG_CONFIG_HOME: join(root, 'config'),
        XDG_DATA_HOME: join(root, 'data'),
        XDG_STATE_HOME: join(root, 'state'),
        LOCALAPPDATA: join(root, 'local'),
        AKOSO_DB: dbFile,
    };
    mkdirSync(configDir, { recursive: true });
    writeFileSync(
        join(configDir, 'settings.json'),
        `${JSON.stringify({ retention: { runs_days: 30, keep_last_per_task: 1 } }, null, 2)}\n`
    );
    writeFileSync(join(configDir, 'note.txt'), 'original note\n');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function cli(...args: string[]) {
    const proc = Bun.spawnSync(['bun', main, ...args], { env, cwd: root });
    return { code: proc.exitCode, out: proc.stdout.toString(), err: proc.stderr.toString() };
}

function addRun(id: number, task: string, state: string, updatedAt: string): string {
    const dir = join(runsRoot, 'app', task, String(id));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'events.ndjson'), `${id}\n`);
    const db = openDb(dbFile);
    try {
        db.run(`INSERT OR IGNORE INTO projects (name, path, created_at, updated_at) VALUES ('app', ?, ?, ?)`, [
            join(root, 'app'),
            updatedAt,
            updatedAt,
        ]);
        db.run(
            `INSERT INTO runs (id, project, task, state, artifact_dir, started_at, updated_at, finished_at)
             VALUES (?, 'app', ?, ?, ?, ?, ?, ?)`,
            [id, task, state, dir, updatedAt, updatedAt, updatedAt]
        );
    } finally {
        db.close();
    }
    return dir;
}

test('prune --dry-run reports without deleting, real prune deletes old folders and vacuums', () => {
    const oldDir = addRun(1, 'T-1', 'merged', '2024-01-01T00:00:00+00:00');
    const latestDir = addRun(2, 'T-1', 'merged', '2024-01-01T00:00:00+00:00');

    const dryText = cli('prune', '--dry-run');
    expect(dryText.code).toBe(0);
    expect(dryText.out).toContain('Would remove 1 run(s)');
    expect(dryText.out).toContain('kept 1 run(s)');
    expect(existsSync(oldDir)).toBe(true);

    const dryJson = cli('prune', '--dry-run', '--json');
    expect(dryJson.code).toBe(0);
    const dryReport = JSON.parse(dryJson.out);
    expect(dryReport).toMatchObject({
        dryRun: true,
        removedRuns: 1,
        keptRuns: 1,
        removedFolders: 1,
        vacuumed: false,
    });
    expect(existsSync(oldDir)).toBe(true);

    const real = cli('prune', '--json');
    expect(real.code).toBe(0);
    const report = JSON.parse(real.out);
    expect(report).toMatchObject({ dryRun: false, removedRuns: 1, vacuumed: true });
    expect(existsSync(oldDir)).toBe(false);
    expect(existsSync(latestDir)).toBe(true);

    const text = cli('prune');
    expect(text.code).toBe(0);
    expect(text.out).toContain('Removed');
    expect(text.out).toContain('vacuumed the database');
});

test('backup and restore roundtrip; restore refuses a running service lock and clears stale pids', () => {
    const db = openDb(dbFile);
    try {
        const now = nowIso();
        db.run(
            "INSERT INTO issues (project, key, title, created_at, updated_at) VALUES ('app', 'T-9', 'Backed up', ?, ?)",
            [now, now]
        );
    } finally {
        db.close();
    }
    const archive = join(root, 'backups', 'snapshot.tar.gz');
    const made = cli('backup', archive);
    expect(made.code).toBe(0);
    expect(made.out).toContain('Backup written');
    expect(made.out).toContain('consistent SQLite');
    expect(existsSync(archive)).toBe(true);
    expect(readFileSync(archive).length).toBeGreaterThan(0);

    const mutate = openDb(dbFile);
    mutate.run("DELETE FROM issues WHERE project = 'app' AND key = 'T-9'");
    mutate.close();
    writeFileSync(join(configDir, 'note.txt'), 'changed note\n');

    // A live service pid lock refuses restore without touching current data.
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, 'ui.pid'), `${process.pid}\n`);
    const refused = cli('restore', archive);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('services are running');
    expect(readFileSync(join(configDir, 'note.txt'), 'utf8')).toBe('changed note\n');
    const check = openDb(dbFile);
    expect((check.query("SELECT COUNT(*) AS n FROM issues WHERE key = 'T-9'").get() as { n: number }).n).toBe(0);
    check.close();
    rmSync(join(stateDir, 'ui.pid'));

    // A stale lock is ignored/removed and restore succeeds.
    writeFileSync(join(stateDir, 'supervisor.pid'), '999999\n');
    const restored = cli('restore', archive);
    expect(restored.code).toBe(0);
    expect(restored.out).toContain('Restored');
    expect(existsSync(join(stateDir, 'supervisor.pid'))).toBe(false);
    expect(readFileSync(join(configDir, 'note.txt'), 'utf8')).toBe('original note\n');
    const after = openDb(dbFile);
    expect((after.query("SELECT title FROM issues WHERE key = 'T-9'").get() as { title: string }).title).toBe(
        'Backed up'
    );
    after.close();

    const missing = cli('restore', join(root, 'missing.tar.gz'));
    expect(missing.code).toBe(1);
    expect(missing.err).toContain('backup archive not found');
});
