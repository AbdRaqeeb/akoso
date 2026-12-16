import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { createRepositories, newIssueServiceFromDb } from '@akoso/core';
import { openDb } from '@akoso/db';

let root: string;
let env: Record<string, string>;
const main = join(import.meta.dir, '..', 'src', 'main.ts');

const AWORIN_CONFIG = {
    project: 'aworin',
    base_branch: 'master',
    worktree_root: '/tmp/agent-room/worktrees/aworin',
    tasks: { adapter: 'markdown', file: 'docs/PLAN.md', id_regex: 'M\\d+\\.\\d+' },
    commands: { setup: ['pnpm install'], checks: ['pnpm lint', 'pnpm typecheck', 'pnpm test'] },
    isolation: { env_script: '.agent/env.sh', copy_env: ['apps/web/.env'], parallel_safe: true },
    agents: {
        builder: { runner: 'claude', model: '', timeout_min: 60 },
        verifier: { runner: 'opencode', model: '', timeout_min: 40 },
        researcher: { runner: 'claude', model: '', timeout_min: 40 },
    },
    limits: { fix_rounds: 2, run_budget_usd: 20, auto_merge: false, max_tasks: 10 },
};

const SUREPLUG_CONFIG = {
    project: 'sureplug',
    base_branch: 'main',
    tasks: { adapter: 'markdown', file: 'docs/TASKS.md', id_regex: 'T-\\d{3,}' },
    commands: { setup: ['pnpm install'], checks: ['pnpm lint', 'pnpm test'] },
};

const AWORIN_PLAN = `# Plan

- [x] **M1.1 Set up the app** — done already
- [ ] **M1.2 Build the dashboard** — main task
  - Accept: the board shows tasks
- [ ] **M1.3 Waiting on design** 🔒 — blocked in the plan
- [ ] **M1.4 Needs an API key** — blocked by supervisor
- [ ] **M1.5 Ship notifications** — still open
`;

const SUREPLUG_TASKS = `# Tasks

- [x] T-001 Initial setup — done
- [ ] T-002 Phone layout — open
- [ ] T-003 Push to remote — waiting
`;

function cli(...args: string[]) {
    const proc = Bun.spawnSync(['bun', main, ...args], { env, cwd: root });
    return { code: proc.exitCode, out: proc.stdout.toString(), err: proc.stderr.toString() };
}

function git(repo: string, ...args: string[]) {
    const proc = Bun.spawnSync(['git', '-C', repo, ...args]);
    if (proc.exitCode !== 0) throw new Error(proc.stderr.toString());
}

function write(path: string, content: string) {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, content);
}

function snapshot(dir: string): Record<string, { hash: string; mtime: number; size: number }> {
    const out: Record<string, { hash: string; mtime: number; size: number }> = {};
    const walk = (path: string) => {
        for (const entry of readdirSync(path, { withFileTypes: true })) {
            if (entry.name === '.git') continue;
            const full = join(path, entry.name);
            if (entry.isDirectory()) {
                walk(full);
                continue;
            }
            const bytes = readFileSync(full);
            const stat = statSync(full);
            out[relative(dir, full)] = {
                hash: createHash('sha256').update(bytes).digest('hex'),
                mtime: stat.mtimeMs,
                size: stat.size,
            };
        }
    };
    walk(dir);
    return out;
}

function makeProject(name: string, branch: string, files: Record<string, string>): string {
    const repo = join(root, 'repos', name);
    git(root, 'init', '-q', '-b', branch, repo);
    git(repo, 'config', 'user.email', 'test@example.com');
    git(repo, 'config', 'user.name', 'Test');
    for (const [rel, content] of Object.entries(files)) write(join(repo, rel), content);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'initial aroom project');
    return repo;
}

let aroomConfigDir: string;
let aworinRepo: string;
const snapshotAroom = () => ({
    registry: snapshot(aroomConfigDir),
    repos: snapshot(join(root, 'repos')),
});
let before: ReturnType<typeof snapshotAroom>;

beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-import-aroom-'));
    env = {
        ...(process.env as Record<string, string>),
        XDG_CONFIG_HOME: join(root, 'config'),
        XDG_DATA_HOME: join(root, 'data'),
        XDG_STATE_HOME: join(root, 'state'),
        LOCALAPPDATA: join(root, 'local'),
        AKOSO_DB: join(root, 'import.db'),
    };
    aworinRepo = makeProject('aworin', 'master', {
        '.agent/config.json': `${JSON.stringify(AWORIN_CONFIG, null, 2)}\n`,
        '.agent/blocked.json': `${JSON.stringify(
            {
                'M1.4': { reason: 'Waiting for API key from billing', at: '2026-12-01T10:00:00+00:00' },
            },
            null,
            2
        )}\n`,
        '.agent/runs/m1.1/run.json': `${JSON.stringify(
            {
                run_id: 'aworin-M1.1',
                kind: 'task',
                project: 'aworin',
                task: 'M1.1',
                title: 'Set up the app',
                state: 'merged',
                step: 'merged',
                started: '2026-11-20T09:00:00+00:00',
                updated: '2026-11-20T09:30:00+00:00',
                finished: '2026-11-20T09:30:00+00:00',
                branch: 'agent/M1.1',
                cost_usd: 2.5,
                verdict: 'PASS',
                error: null,
                checks: { 'pnpm test': { state: 'pass', exit: 0 } },
                merge: { sha: 'abc123', ticked: true },
            },
            null,
            2
        )}\n`,
        '.agent/runs/m1.2/run.json': `${JSON.stringify(
            {
                run_id: 'aworin-M1.2',
                kind: 'task',
                project: 'aworin',
                task: 'M1.2',
                title: 'Build the dashboard',
                state: 'passed',
                step: 'ready to merge',
                started: '2026-12-02T08:00:00+00:00',
                updated: '2026-12-02T08:45:00+00:00',
                finished: '2026-12-02T08:45:00+00:00',
                branch: 'agent/M1.2',
                worktree: '/tmp/agent-room/worktrees/aworin/M1.2',
                cost_usd: 1.25,
                verdict: 'PASS',
                verdict_detail: 'ok',
                error: null,
                checks: { 'pnpm test': { state: 'pass', exit: 0 } },
            },
            null,
            2
        )}\n`,
        '.agent/runs/m1.4/run.json': `${JSON.stringify(
            {
                run_id: 'aworin-M1.4',
                kind: 'task',
                project: 'aworin',
                task: 'M1.4',
                title: 'Needs an API key',
                state: 'needs-human',
                step: 'verification failed',
                started: '2026-12-03T08:00:00+00:00',
                updated: '2026-12-03T08:20:00+00:00',
                finished: '2026-12-03T08:20:00+00:00',
                cost_usd: 0.5,
                verdict: 'FAIL',
                error: null,
                issues: '- missing env',
            },
            null,
            2
        )}\n`,
        'docs/PLAN.md': AWORIN_PLAN,
    });
    const sureplugRepo = makeProject('sureplug', 'main', {
        '.agent/config.json': `${JSON.stringify(SUREPLUG_CONFIG, null, 2)}\n`,
        '.agent/blocked.json': `${JSON.stringify(
            { 'T-003': { reason: 'Remote is not configured', at: '2026-12-04T09:00:00+00:00' } },
            null,
            2
        )}\n`,
        'docs/TASKS.md': SUREPLUG_TASKS,
    });
    aroomConfigDir = join(root, 'config', 'agent-room');
    mkdirSync(aroomConfigDir, { recursive: true });
    writeFileSync(
        join(aroomConfigDir, 'registry.json'),
        `${JSON.stringify(
            {
                version: 1,
                ui: { host: '127.0.0.1', port: 4400 },
                defaults: { worktree_root: '~/.local/share/agent-room/worktrees', fix_rounds: 2, auto_merge: false },
                projects: { aworin: aworinRepo, sureplug: sureplugRepo },
            },
            null,
            2
        )}\n`
    );
    before = snapshotAroom();
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

test('import aroom registers projects and imports the aroom dashboard state read-only', () => {
    const result = cli('import', 'aroom');
    expect(result.code).toBe(0);
    expect(result.out).toContain('aworin: issues 5 imported');
    expect(result.out).toContain('sureplug: issues 3 imported');
    expect(result.out).toContain('issues 8 imported');
    expect(result.out).toContain('blocked 2 imported');
    expect(result.out).toContain('runs 3 imported');

    const db = openDb(env.AKOSO_DB as string);
    try {
        const repos = createRepositories(db);
        const projects = db.query('SELECT name, path FROM projects ORDER BY name').all() as {
            name: string;
            path: string;
        }[];
        expect(projects.map((p) => p.name)).toEqual(['aworin', 'sureplug']);
        expect(projects.find((p) => p.name === 'aworin')?.path).toContain('aworin');

        const issues = newIssueServiceFromDb({ DB: db });
        const byKey = (project: string) =>
            Object.fromEntries(issues.list({ project }).map((issue) => [issue.key, issue]));
        const aworin = byKey('aworin');
        expect(Object.keys(aworin).sort()).toEqual(['M1.1', 'M1.2', 'M1.3', 'M1.4', 'M1.5']);
        expect(aworin['M1.1']?.status).toBe('done');
        expect(aworin['M1.2']?.status).toBe('todo');
        expect(aworin['M1.2']?.acceptance).toEqual(['the board shows tasks']);
        expect(aworin['M1.3']?.status).toBe('blocked');
        expect(aworin['M1.4']).toMatchObject({
            status: 'blocked',
            blockedReason: 'Waiting for API key from billing',
            blockedAt: '2026-12-01T10:00:00+00:00',
        });
        expect(aworin['M1.5']?.status).toBe('todo');
        expect(issues.counts('aworin')).toMatchObject({ todo: 2, done: 1, blocked: 2 });

        const sureplug = byKey('sureplug');
        expect(sureplug['T-001']?.status).toBe('done');
        expect(sureplug['T-002']?.status).toBe('todo');
        expect(sureplug['T-003']).toMatchObject({
            status: 'blocked',
            blockedReason: 'Remote is not configured',
        });
        expect(issues.counts('sureplug')).toMatchObject({ todo: 1, done: 1, blocked: 1 });

        const runs = repos.run.list({ project: 'aworin', limit: 50 });
        expect(runs).toHaveLength(3);
        const byTask = Object.fromEntries(runs.map((run) => [run.task, run]));
        expect(byTask['M1.2']).toMatchObject({ state: 'passed', step: 'ready to merge', costUsd: 1.25 });
        expect(byTask['M1.2']?.data).toMatchObject({ verdict: 'PASS', imported_from: 'aroom' });
        expect(byTask['M1.2']?.issueId).toBe(aworin['M1.2']?.id);
        expect(byTask['M1.1']).toMatchObject({ state: 'merged', costUsd: 2.5 });
        expect(byTask['M1.1']?.data).toMatchObject({ verdict: 'PASS' });
        expect(byTask['M1.4']).toMatchObject({ state: 'needs-human', costUsd: 0.5 });
        expect(byTask['M1.4']?.data).toMatchObject({ verdict: 'FAIL' });
        expect(repos.cost.list({ project: 'aworin', limit: 50 })).toHaveLength(3);
        expect(
            repos.cost
                .list({ project: 'aworin', limit: 50 })
                .map((c) => c.costUsd)
                .sort()
        ).toEqual([0.5, 1.25, 2.5]);
    } finally {
        db.close(true);
    }

    // aroom's registry, config, task and run files are byte-identical and untouched.
    expect(snapshotAroom()).toEqual(before);
});

test('import is idempotent on a second run', () => {
    const again = cli('import', 'aroom');
    expect(again.code).toBe(0);
    expect(again.out).toContain('0 projects (2 already registered)');
    expect(again.out).toContain('issues 0 imported / 8 skipped');
    expect(again.out).toContain('blocked 0 imported / 2 skipped');
    expect(again.out).toContain('runs 0 imported / 3 skipped');

    const db = openDb(env.AKOSO_DB as string);
    try {
        const repos = createRepositories(db);
        const count = (table: string) => (db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
        expect(count('projects')).toBe(2);
        expect(count('issues')).toBe(8);
        expect(count('runs')).toBe(3);
        expect(count('costs')).toBe(3);
        expect(repos.run.list({ project: 'aworin', limit: 50 })).toHaveLength(3);
        expect(count('project_members')).toBe(0);
    } finally {
        db.close(true);
    }
    expect(snapshotAroom()).toEqual(before);
});

test('--from accepts an explicit registry path and reports a missing one cleanly', () => {
    const repo = join(root, 'repos', 'other');
    git(root, 'init', '-q', '-b', 'main', repo);
    git(repo, 'config', 'user.email', 'test@example.com');
    git(repo, 'config', 'user.name', 'Test');
    write(
        join(repo, '.agent/config.json'),
        JSON.stringify({ tasks: { adapter: 'markdown', file: 'docs/PLAN.md', id_regex: 'X-\\d+' } })
    );
    write(join(repo, 'docs/PLAN.md'), '- [ ] **X-01 Only task** — one\n');
    const registry = join(root, 'elsewhere', 'registry.json');
    write(registry, JSON.stringify({ projects: { other: repo } }));

    const imported = cli('import', 'aroom', '--from', registry);
    expect(imported.code).toBe(0);
    expect(imported.out).toContain('other: issues 1 imported');

    const missing = cli('import', 'aroom', '--from', join(root, 'nope', 'registry.json'));
    expect(missing.code).toBe(1);
    expect(missing.err).toContain('no aroom registry');
    expect(missing.err).not.toContain('    at ');
});
