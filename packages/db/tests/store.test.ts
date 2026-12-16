import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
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
        openDb(path).close();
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
