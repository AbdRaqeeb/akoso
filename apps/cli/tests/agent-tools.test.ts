import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newIssueServiceFromDb, newRunRepository } from '@akoso/core';
import { type Database, openDb } from '@akoso/db';

let root: string;
let baseEnv: Record<string, string>;
let counter = 0;
const main = join(import.meta.dir, '..', 'src', 'main.ts');

beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-agent-cli-'));
    baseEnv = {
        ...(process.env as Record<string, string>),
        XDG_CONFIG_HOME: join(root, 'config'),
        XDG_DATA_HOME: join(root, 'data'),
        XDG_STATE_HOME: join(root, 'state'),
        LOCALAPPDATA: join(root, 'local'),
    };
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

interface Fixture {
    env: Record<string, string>;
    dbPath: string;
    runId: number;
}

/** A temp DB with project demo, issues T-1/T-2 and a running run for T-1. */
function fixture(extraEnv: Record<string, string | undefined> = {}): Fixture {
    const dbPath = join(root, `cli-${++counter}.db`);
    const db: Database = openDb(dbPath);
    const now = new Date().toISOString();
    db.run('INSERT INTO projects (name, path, created_at, updated_at) VALUES (?, ?, ?, ?)', ['demo', root, now, now]);
    const issues = newIssueServiceFromDb({ DB: db });
    issues.create({ project: 'demo', key: 'T-1', title: 'Current task' });
    issues.create({ project: 'demo', key: 'T-2', title: 'Other task' });
    const run = newRunRepository({ DB: db }).create({
        project: 'demo',
        task: 'T-1',
        state: 'building',
        step: 'builder',
        artifactDir: join(root, `run-${counter}`),
    });
    db.close(true);
    const env: Record<string, string> = {
        ...baseEnv,
        AKOSO_DB: dbPath,
        AKOSO_PROJECT: 'demo',
        AKOSO_TASK: 'T-1',
        AKOSO_RUN_ID: String(run.id),
        AKOSO_AGENT: 'builder',
    };
    for (const [key, value] of Object.entries(extraEnv)) {
        if (value === undefined) delete env[key];
        else env[key] = value;
    }
    return { env, dbPath, runId: run.id };
}

function cli(runEnv: Record<string, string>, ...args: string[]) {
    const proc = Bun.spawnSync(['bun', main, ...args], { env: runEnv, cwd: root });
    return { code: proc.exitCode, out: proc.stdout.toString(), err: proc.stderr.toString() };
}

function withDb<T>(path: string, fn: (db: Database) => T): T {
    const db = openDb(path);
    try {
        return fn(db);
    } finally {
        db.close(true);
    }
}

test('agent issue new files a follow-up with created_by set to the agent', () => {
    const f = fixture();
    const result = cli(
        f.env,
        'agent',
        'issue',
        'new',
        'Fix',
        'flaky',
        'test',
        '--body',
        'Cover the retry path.',
        '--blocks',
        'T-1',
        '--label',
        'test,flaky',
        '--json'
    );
    expect(result.code).toBe(0);
    const created = JSON.parse(result.out) as {
        key: string;
        createdBy: string;
        source: string;
        status: string;
        body: string;
        labels: string[];
        blockedBy: string[];
    };
    expect(created).toMatchObject({
        key: 'T-3',
        title: 'Fix flaky test',
        createdBy: 'builder',
        source: 'agent',
        status: 'todo',
        body: 'Cover the retry path.',
        labels: ['flaky', 'test'],
        blockedBy: ['T-1'],
    });
    const stored = withDb(f.dbPath, (db) => newIssueServiceFromDb({ DB: db }).require('demo', 'T-3'));
    expect(stored.createdBy).toBe('builder');
    expect(stored.blockedBy).toEqual(['T-1']);
});

test('agent comment posts on its own task thread as the agent', () => {
    const f = fixture();
    const result = cli(f.env, 'agent', 'comment', 'Using', 'the', 'existing', 'API.');
    expect(result.code).toBe(0);
    expect(result.out).toContain('Commented on T-1');
    const comments = withDb(f.dbPath, (db) => newIssueServiceFromDb({ DB: db }).comments('demo', 'T-1'));
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({
        author: 'builder',
        authorKind: 'agent',
        body: 'Using the existing API.',
        runId: f.runId,
    });
});

test('agent block marks its task blocked by KEY', () => {
    const f = fixture();
    const result = cli(f.env, 'agent', 'block', 'T-2');
    expect(result.code).toBe(0);
    expect(result.out).toContain('T-1 is blocked by T-2');
    const issue = withDb(f.dbPath, (db) => newIssueServiceFromDb({ DB: db }).require('demo', 'T-1'));
    expect(issue.blockedBy).toEqual(['T-2']);
});

test('agent ask posts the question and pauses the run as waiting', () => {
    const f = fixture();
    const result = cli(f.env, 'agent', 'ask', 'Which API version should we target?');
    expect(result.code).toBe(0);
    expect(result.out).toContain('waiting for a reply');
    withDb(f.dbPath, (db) => {
        const issues = newIssueServiceFromDb({ DB: db });
        const comments = issues.comments('demo', 'T-1');
        expect(comments.at(-1)).toMatchObject({
            author: 'builder',
            authorKind: 'agent',
            body: 'Which API version should we target?',
            runId: f.runId,
        });
        expect(issues.require('demo', 'T-1').status).toBe('in_review');
        const run = newRunRepository({ DB: db }).get(f.runId);
        expect(run).toMatchObject({
            state: 'waiting',
            step: 'question',
            data: { question: 'Which API version should we target?' },
        });
        expect(typeof run?.data.question_at).toBe('string');
    });
});

test('agent tools fail clearly outside a run or with a stale run id', () => {
    const missing = fixture({ AKOSO_PROJECT: undefined, AKOSO_TASK: undefined, AKOSO_RUN_ID: undefined });
    const noEnv = cli(missing.env, 'agent', 'comment', 'hello');
    expect(noEnv.code).toBe(1);
    expect(noEnv.err).toContain('not inside an Akoso run');
    expect(noEnv.err).toContain('AKOSO_PROJECT');

    const stale = fixture({ AKOSO_RUN_ID: '404' });
    const noRun = cli(stale.env, 'agent', 'block', 'T-2');
    expect(noRun.code).toBe(1);
    expect(noRun.err).toContain('no run 404');

    const wrong = fixture({ AKOSO_TASK: 'T-2' });
    const mismatch = cli(wrong.env, 'agent', 'comment', 'hello');
    expect(mismatch.code).toBe(1);
    expect(mismatch.err).toContain('belongs to demo/T-1');

    const badBlock = cli(fixture().env, 'agent', 'block', 'T-404');
    expect(badBlock.code).toBe(1);
    expect(badBlock.err).toContain('no issue T-404');
});

test('existing agent runner help and usage still work; mcp is listed', () => {
    const help = cli(fixture().env, 'agent', '--help');
    expect(help.code).toBe(0);
    expect(help.out).toContain('akoso agent <runner> "prompt"');
    expect(help.out).toContain('akoso agent issue new');
    const missing = cli(fixture().env, 'agent', 'issue', 'list');
    expect(missing.code).toBe(2);
    expect(missing.err).toContain('akoso agent issue new');
    const mainHelp = cli(fixture().env, '--help');
    expect(mainHelp.out).toContain('Run the MCP stdio server');
});
