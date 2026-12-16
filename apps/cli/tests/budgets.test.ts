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
    root = mkdtempSync(join(tmpdir(), 'akoso-budgets-cli-'));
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

function makeProject(name: string): string {
    const repo = join(root, name);
    mkdirSync(join(repo, 'docs'), { recursive: true });
    Bun.spawnSync(['git', '-C', repo, 'init', '-q', '-b', 'main']);
    Bun.spawnSync(['git', '-C', repo, 'config', 'user.email', 't@e.com']);
    Bun.spawnSync(['git', '-C', repo, 'config', 'user.name', 't']);
    writeFileSync(join(repo, 'README.md'), '# app\n');
    Bun.spawnSync(['git', '-C', repo, 'add', '.']);
    Bun.spawnSync(['git', '-C', repo, 'commit', '-q', '-m', 'init']);
    expect(cli('init', repo).code).toBe(0);
    return repo;
}

test('budget CLI sets, lists with spend status, updates caps and removes budgets', () => {
    const repo = makeProject('spend');
    // Another project only exists in the DB and records agent spend for scout.
    const empty = cli('budget', 'list', '--json');
    expect(empty.code).toBe(0);
    expect(JSON.parse(empty.out)).toEqual([]);
    expect(cli('budget', 'list').out).toContain('No budgets configured.');

    const projectSet = cli('budget', 'set', 'project', 'spend', '7', '--json');
    expect(projectSet.code).toBe(0);
    const projectBudget = JSON.parse(projectSet.out) as {
        id: number;
        scope: string;
        target: string;
        monthlyCapUsd: number;
    };
    expect(projectBudget).toMatchObject({ scope: 'project', target: 'spend', monthlyCapUsd: 7 });

    const humanUpdate = cli('budget', 'set', 'project', 'spend', '7');
    expect(humanUpdate.code).toBe(0);
    expect(humanUpdate.out).toContain('Updated project budget for spend: $7.00/month');

    expect(cli('budget', 'set', 'agent', 'scout', '10').code).toBe(0);
    expect(cli('budget', 'set', 'portfolio', 'default', '10').code).toBe(0);

    const month = new Date().toISOString().slice(0, 7);
    const db = openDb(join(root, 'cli.db'));
    try {
        const now = nowIso();
        db.run('INSERT INTO projects (name, path, created_at, updated_at) VALUES (?, ?, ?, ?)', [
            'other',
            repo,
            now,
            now,
        ]);
        const costs = newCostRepository({ DB: db });
        costs.insertHistory({
            ts: `${month}-05T10:00:00+00:00`,
            project: 'spend',
            task: 'T-1',
            agent: 'scout',
            runner: 'mock',
            model: 'm1',
            costUsd: 4,
        });
        costs.insertHistory({
            ts: `${month}-06T10:00:00+00:00`,
            project: 'spend',
            task: 'T-2',
            agent: 'builder',
            runner: 'mock',
            model: 'm1',
            costUsd: 2,
        });
        costs.insertHistory({
            ts: `${month}-07T10:00:00+00:00`,
            project: 'other',
            task: 'T-1',
            agent: 'scout',
            runner: 'mock',
            model: 'm1',
            costUsd: 4,
        });
    } finally {
        db.close(true);
    }

    const listed = cli('budget', 'list', '--json');
    expect(listed.code).toBe(0);
    const statuses = JSON.parse(listed.out) as {
        scope: string;
        target: string;
        spendUsd: number;
        capUsd: number;
        percent: number;
        state: string;
        period: string;
    }[];
    const byKey = new Map(statuses.map((item) => [`${item.scope}:${item.target}`, item]));
    expect(statuses).toHaveLength(3);
    expect(byKey.get('project:spend')).toMatchObject({
        spendUsd: 6,
        capUsd: 7,
        percent: 85.71,
        state: 'warning',
        period: month,
    });
    expect(byKey.get('agent:scout')).toMatchObject({ spendUsd: 8, capUsd: 10, percent: 80, state: 'warning' });
    expect(byKey.get('portfolio:default')).toMatchObject({
        spendUsd: 10,
        capUsd: 10,
        percent: 100,
        state: 'exceeded',
    });

    const human = cli('budget', 'list');
    expect(human.code).toBe(0);
    expect(human.out).toContain('project');
    expect(human.out).toContain('spend');
    expect(human.out).toContain('$6.00 / $7.00');
    expect(human.out).toContain('85.71%');
    expect(human.out).toContain('warning');
    expect(human.out).toContain('exceeded');

    const removed = cli('budget', 'remove', 'project', 'spend', '--json');
    expect(removed.code).toBe(0);
    expect(JSON.parse(removed.out)).toMatchObject({ removed: true, id: projectBudget.id });
    expect(cli('budget', 'remove', 'project', 'spend').code).toBe(1);
    expect(cli('budget', 'remove', 'project', 'spend').err).toContain('no budget for project spend');
    expect(cli('budget', 'list', '--json').out).not.toContain('project');

    const badScope = cli('budget', 'set', 'nope', 'x', '5');
    expect(badScope.code).toBe(2);
    expect(badScope.err).toContain('scope must be one of');
    const badCap = cli('budget', 'set', 'project', 'spend', '0');
    expect(badCap.code).toBe(2);
    expect(badCap.err).toContain('positive number');
    const badProject = cli('budget', 'set', 'project', 'ghost', '5');
    expect(badProject.code).toBe(2);
    expect(badProject.err).toContain('unknown project: ghost');
    expect(cli('budget', 'help').code).toBe(0);
});
