import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isAppError, nowIso } from '@akoso/shared';
import { currentVersion, dbInfo, MIGRATIONS, migrate, openDb, SCHEMA_VERSION, withDb, writeTx } from '../src';

let dir: string;
let path: string;

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'akoso-db-'));
    path = join(dir, 'nested', 'akoso.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const count = (table: string): number =>
    withDb((db) => (db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n, path);

async function spawnAll(args: string[][]): Promise<number[]> {
    const procs = args.map((a) =>
        Bun.spawn(['bun', join(import.meta.dir, a[0] as string), ...a.slice(1)], { stderr: 'pipe' })
    );
    return Promise.all(procs.map((p) => p.exited));
}

describe('store', () => {
    test('migrates an empty database to the latest schema', () => {
        withDb((db) => {
            expect(currentVersion(db)).toBe(SCHEMA_VERSION);
            const tables = (
                db.query("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]
            ).map((r) => r.name);
            for (const t of [
                'projects',
                'issues',
                'issue_deps',
                'issue_labels',
                'comments',
                'runs',
                'costs',
                'activity',
                'approvals',
                'agent_sessions',
            ]) {
                expect(tables).toContain(t);
            }
        }, path);
    });

    test('migration v16 puts existing projects and the mission in the default portfolio', () => {
        mkdirSync(join(dir, 'nested'), { recursive: true });
        const raw = new Database(path, { create: true, strict: true });
        raw.run('CREATE TABLE schema_version (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
        raw.run('PRAGMA foreign_keys = OFF');
        for (const migration of MIGRATIONS.filter((item) => item.version <= 15)) {
            if (migration.disableForeignKeys) raw.run('PRAGMA foreign_keys = OFF');
            raw.run(migration.sql);
            raw.run('INSERT INTO schema_version (version, applied_at) VALUES (?, ?)', [migration.version, nowIso()]);
            if (migration.disableForeignKeys) raw.run('PRAGMA foreign_keys = ON');
        }
        raw.run('PRAGMA foreign_keys = ON');
        const now = nowIso();
        raw.run("INSERT INTO projects (name, path, created_at, updated_at) VALUES ('legacy', '/repo', ?, ?)", [
            now,
            now,
        ]);
        raw.run("INSERT INTO goals (project, title, created_at, updated_at) VALUES (NULL, 'Old mission', ?, ?)", [
            now,
            now,
        ]);
        raw.run(
            "INSERT INTO goals (project, parent_id, title, created_at, updated_at) VALUES ('legacy', 1, 'Old goal', ?, ?)",
            [now, now]
        );
        raw.close(true);

        withDb((db) => {
            expect(currentVersion(db)).toBe(SCHEMA_VERSION);
            const portfolio = db.query("SELECT id, name FROM portfolios WHERE id = 'default'").get() as {
                id: string;
                name: string;
            };
            expect(portfolio).toMatchObject({ id: 'default', name: 'Default' });
            const project = db.query("SELECT name, portfolio_id FROM projects WHERE name = 'legacy'").get() as {
                name: string;
                portfolio_id: string;
            };
            expect(project.portfolio_id).toBe('default');
            const mission = db.query('SELECT project, portfolio_id FROM goals WHERE id = 1').get() as {
                project: string | null;
                portfolio_id: string | null;
            };
            expect(mission).toEqual({ project: null, portfolio_id: 'default' });
            const projectGoal = db.query('SELECT project, portfolio_id, parent_id FROM goals WHERE id = 2').get() as {
                project: string | null;
                portfolio_id: string | null;
                parent_id: number | null;
            };
            expect(projectGoal).toMatchObject({ project: 'legacy', portfolio_id: null, parent_id: 1 });
            expect((db.query('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys).toBe(1);
            expect(() =>
                db.run(
                    "INSERT INTO issues (project, key, title, created_at, updated_at) VALUES ('legacy', 'T-1', 'x', ?, ?)",
                    [now, now]
                )
            ).not.toThrow();
            db.run("DELETE FROM projects WHERE name = 'legacy'");
            expect((db.query('SELECT COUNT(*) AS n FROM issues').get() as { n: number }).n).toBe(0);
        }, path);
    });

    test('migration v17 backfills FTS tables and keeps them in sync on an upgraded database', () => {
        mkdirSync(join(dir, 'nested'), { recursive: true });
        const raw = new Database(path, { create: true, strict: true });
        raw.run('CREATE TABLE schema_version (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
        raw.run('PRAGMA foreign_keys = OFF');
        for (const migration of MIGRATIONS.filter((item) => item.version <= 16)) {
            if (migration.disableForeignKeys) raw.run('PRAGMA foreign_keys = OFF');
            raw.run(migration.sql);
            raw.run('INSERT INTO schema_version (version, applied_at) VALUES (?, ?)', [migration.version, nowIso()]);
            if (migration.disableForeignKeys) raw.run('PRAGMA foreign_keys = ON');
        }
        raw.run('PRAGMA foreign_keys = ON');
        const now = nowIso();
        raw.run("INSERT INTO projects (name, path, created_at, updated_at) VALUES ('legacy', '/repo', ?, ?)", [
            now,
            now,
        ]);
        const issue = raw.run(
            "INSERT INTO issues (project, key, title, body, acceptance, created_at, updated_at) VALUES ('legacy', 'T-1', 'Authentication bug', 'Session expires', '[\"stay logged in\"]', ?, ?)",
            [now, now]
        );
        const issueId = Number(issue.lastInsertRowid);
        raw.run("INSERT INTO issue_labels (issue_id, label) VALUES (?, 'regression')", [issueId]);
        raw.run(
            "INSERT INTO runs (project, task, issue_id, state, data, started_at, updated_at) VALUES ('legacy', 'T-1', ?, 'building', ?, ?, ?)",
            [issueId, JSON.stringify({ title: 'Deployed preview', error: 'flaky network' }), now, now]
        );
        raw.run(
            "INSERT INTO comments (issue_id, author, body, created_at) VALUES (?, 'alice', 'Rollback carefully', ?)",
            [issueId, now]
        );
        raw.run(
            "INSERT INTO agents (project, name, role, runner, skills, instructions, created_at, updated_at) VALUES ('legacy', 'builder', 'builder', 'mock', ?, 'Use TypeScript strict mode', ?, ?)",
            ['["tests"]', now, now]
        );
        raw.close(true);

        withDb((db) => {
            expect(currentVersion(db)).toBe(SCHEMA_VERSION);
            const hit = (table: string, query: string) =>
                db.query(`SELECT rowid FROM ${table} WHERE ${table} MATCH ?`).all(query) as { rowid: number }[];
            expect(hit('issues_fts', '"authentication"*')).toHaveLength(1);
            expect(hit('issues_fts', '"regression"*')).toHaveLength(1);
            expect(hit('runs_fts', '"deployed"*')).toHaveLength(1);
            expect(hit('runs_fts', '"flaky"*')).toHaveLength(1);
            expect(hit('comments_fts', '"rollback"*')).toHaveLength(1);
            expect(hit('agents_fts', '"typescript"*')).toHaveLength(1);
            expect(db.query("SELECT mcp FROM agents WHERE project = 'legacy' AND name = 'builder'").get()).toEqual({
                mcp: '{}',
            });
            db.run("UPDATE issues SET title = 'Renamed issue' WHERE id = ?", [issueId]);
            expect(hit('issues_fts', '"authentication"*')).toHaveLength(0);
            expect(hit('issues_fts', '"renamed"*')).toHaveLength(1);
            expect(hit('comments_fts', '"renamed"*')).toHaveLength(1);
            db.run("DELETE FROM issue_labels WHERE issue_id = ? AND label = 'regression'", [issueId]);
            expect(hit('issues_fts', '"regression"*')).toHaveLength(0);
        }, path);
    });

    test('migrate is idempotent', () => {
        withDb((db) => {
            expect(migrate(db)).toBe(SCHEMA_VERSION);
            expect(migrate(db)).toBe(SCHEMA_VERSION);
        }, path);
        expect(count('schema_version')).toBe(MIGRATIONS.length);
    });

    test('uses WAL and enforces foreign keys', () => {
        withDb((db) => {
            expect((db.query('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode).toBe('wal');
            expect(() =>
                db.run(
                    "INSERT INTO issues (project, key, title, created_at, updated_at) VALUES ('nope','1','t','x','x')"
                )
            ).toThrow();
        }, path);
    });

    test('issue constraints: unique key, valid status, no self-dependency, cascade', () => {
        const now = nowIso();
        withDb((db) => {
            db.run("INSERT INTO projects (name, path, created_at, updated_at) VALUES ('p','/p',?,?)", [now, now]);
            const insert = (key: string, status = 'todo') =>
                db.run(
                    'INSERT INTO issues (project, key, title, status, created_at, updated_at) VALUES (?,?,?,?,?,?)',
                    ['p', key, 't', status, now, now]
                );
            insert('A1');
            expect(() => insert('A1')).toThrow();
            expect(() => insert('A2', 'wip')).toThrow();
            const { id } = db.query("SELECT id FROM issues WHERE key='A1'").get() as { id: number };
            expect(() => db.run('INSERT INTO issue_deps VALUES (?, ?)', [id, id])).toThrow();
            db.run("DELETE FROM projects WHERE name='p'");
        }, path);
        expect(count('issues')).toBe(0);
    });

    test('a failed transaction rolls back', () => {
        withDb((db) => {
            expect(() =>
                writeTx(db, () => {
                    db.run("INSERT INTO activity (ts, kind) VALUES ('t', 'x')");
                    throw new Error('boom');
                })
            ).toThrow('boom');
        }, path);
        expect(count('activity')).toBe(0);
    });

    test('refuses a database from a newer version', () => {
        withDb((db) => db.run("INSERT INTO schema_version VALUES (?, 'x')", [SCHEMA_VERSION + 1]), path);
        try {
            openDb(path);
            throw new Error('expected openDb to refuse');
        } catch (error) {
            expect(isAppError(error, 'db/schema-too-new')).toBe(true);
        }
        expect(dbInfo(path).error).toContain('newer');
    });

    test('processes creating the database at once apply each migration once', async () => {
        const codes = await spawnAll(Array.from({ length: 4 }, () => ['writer.ts', path, '0', '0']));
        expect(codes).toEqual([0, 0, 0, 0]);
        expect(count('schema_version')).toBe(MIGRATIONS.length);
    });

    test('concurrent writers never fail with "database is locked"', async () => {
        openDb(path).close(true);
        const codes = await spawnAll(Array.from({ length: 4 }, (_, w) => ['writer.ts', path, String(w), '200']));
        expect(codes).toEqual([0, 0, 0, 0]);
        expect(count('activity')).toBe(800);
    }, 60_000);

    test('dbInfo reports version and size', () => {
        const info = dbInfo(path);
        expect(info.error).toBe('');
        expect(info.version).toBe(SCHEMA_VERSION);
        expect(info.journal).toBe('wal');
        expect(info.sizeBytes).toBeGreaterThan(0);
    });
});
