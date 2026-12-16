import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newCostRepository } from '@akoso/core';
import { openDb } from '@akoso/db';
import { nowIso } from '@akoso/shared';

let root: string;
let env: Record<string, string>;
const main = join(import.meta.dir, '..', 'src', 'main.ts');

beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-costs-cli-'));
    env = {
        ...(process.env as Record<string, string>),
        XDG_CONFIG_HOME: join(root, 'config'),
        XDG_DATA_HOME: join(root, 'data'),
        XDG_STATE_HOME: join(root, 'state'),
        LOCALAPPDATA: join(root, 'local'),
        AKOSO_DB: join(root, 'cli.db'),
    };
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function cli(...args: string[]) {
    const proc = Bun.spawnSync(['bun', main, ...args], { env, cwd: root });
    return { code: proc.exitCode, out: proc.stdout.toString(), err: proc.stderr.toString() };
}

function git(repo: string, ...args: string[]) {
    Bun.spawnSync(['git', '-C', repo, ...args]);
}

test('costs shows totals, breakdown and monthly output, with project and format flags', () => {
    const repo = join(root, 'spend');
    mkdirSync(join(repo, 'docs'), { recursive: true });
    git(root, 'init', '-q', '-b', 'main', repo);
    git(repo, 'config', 'user.email', 't@e.com');
    git(repo, 'config', 'user.name', 't');
    writeFileSync(join(repo, 'docs', 'PLAN.md'), '- [ ] **T1.1 First** — go\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');
    expect(cli('init', repo).code).toBe(0);

    const db = openDb(join(root, 'cli.db'));
    try {
        const costs = newCostRepository({ DB: db });
        costs.insertHistory({
            ts: '2026-01-15T10:00:00+00:00',
            project: 'spend',
            task: 'T-1',
            agent: 'builder',
            runner: 'mock',
            model: 'm1',
            inputTokens: 100,
            outputTokens: 50,
            cacheTokens: 10,
            costUsd: 1.5,
        });
        costs.insertHistory({
            ts: '2026-01-20T10:00:00+00:00',
            project: 'spend',
            task: 'T-1',
            agent: 'verifier',
            runner: 'claude',
            model: 'c1',
            inputTokens: 20,
            outputTokens: 10,
            cacheTokens: 0,
            costUsd: 0.5,
        });
        costs.insertHistory({
            ts: '2026-02-05T10:00:00+00:00',
            project: 'spend',
            task: 'T-1',
            agent: 'builder',
            runner: 'mock',
            model: 'm1',
            inputTokens: 200,
            outputTokens: 100,
            cacheTokens: 50,
            costUsd: 2,
        });
        costs.insertHistory({
            ts: '2026-02-15T10:00:00+00:00',
            project: 'other',
            task: 'T-1',
            agent: 'builder',
            runner: 'mock',
            model: 'm1',
            inputTokens: 10,
            outputTokens: 20,
            cacheTokens: 30,
            costUsd: 3,
        });
        const now = nowIso();
        db.run('INSERT INTO projects (name, path, created_at, updated_at) VALUES (?, ?, ?, ?)', [
            'other',
            repo,
            now,
            now,
        ]);
    } finally {
        db.close(true);
    }

    const json = cli('costs', '-p', 'spend', '--json');
    expect(json.code).toBe(0);
    const report = JSON.parse(json.out);
    expect(report.totals).toEqual({
        costUsd: 4,
        tokensIn: 320,
        tokensOut: 160,
        tokensCached: 60,
        tokensTotal: 540,
        runs: 3,
    });
    expect(report.buckets.map((b: { key: string }) => b.key)).toEqual(['builder', 'verifier']);
    expect(report.monthly.map((m: { month: string }) => m.month)).toEqual(['2026-01', '2026-02']);

    const byIssue = JSON.parse(cli('costs', '-p', 'spend', '--by', 'issue', '--json').out);
    expect(byIssue.buckets[0]).toMatchObject({ key: 'spend:T-1', costUsd: 4 });
    const byModel = JSON.parse(cli('costs', '-p', 'spend', '--by', 'model', '--json').out);
    expect(byModel.buckets.map((b: { key: string }) => b.key)).toEqual(['mock/m1', 'claude/c1']);
    const feb = JSON.parse(cli('costs', '-p', 'spend', '--from', '2026-02-01', '--to', '2026-02-28', '--json').out);
    expect(feb.totals.costUsd).toBe(2);

    const all = JSON.parse(cli('costs', '--json').out);
    expect(all.totals.costUsd).toBe(7);

    const text = cli('costs', '-p', 'spend', '--by', 'month');
    expect(text.code).toBe(0);
    expect(text.out).toContain('Total: $4.00');
    expect(text.out).toContain('320 in / 160 out / 60 cached tokens (540 total)');
    expect(text.out).toContain('2026-01');
    expect(text.out).toContain('2026-02');
    expect(text.out).toContain('$4.00');

    const unknown = cli('costs', '-p', 'ghost');
    expect(unknown.code).toBe(2);
    expect(unknown.err).toContain('unknown project: ghost');

    const badBy = cli('costs', '-p', 'spend', '--by', 'nope');
    expect(badBy.code).toBe(2);
    expect(badBy.err).toContain('--by must be one of');

    const badDate = cli('costs', '-p', 'spend', '--from', '2026-02-30');
    expect(badDate.code).toBe(2);
    expect(badDate.err).toContain('not a valid date');

    const reversed = cli('costs', '-p', 'spend', '--from', '2026-03-01', '--to', '2026-01-01');
    expect(reversed.code).toBe(2);
    expect(reversed.err).toContain('--from must not be after --to');
});
