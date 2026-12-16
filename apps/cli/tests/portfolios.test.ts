import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let root: string;
let env: Record<string, string>;
const main = join(import.meta.dir, '..', 'src', 'main.ts');

beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-portfolio-cli-'));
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

function makeProject(name: string): void {
    const repo = join(root, name);
    mkdirSync(repo, { recursive: true });
    Bun.spawnSync(['git', '-C', repo, 'init', '-q', '-b', 'main']);
    Bun.spawnSync(['git', '-C', repo, 'config', 'user.email', 't@e.com']);
    Bun.spawnSync(['git', '-C', repo, 'config', 'user.name', 't']);
    expect(cli('init', repo).code).toBe(0);
}

test('portfolio CLI creates a portfolio with a mission and moves projects', () => {
    makeProject('demo');

    const list = cli('portfolio', 'list', '--json');
    expect(list.code).toBe(0);
    const initial = JSON.parse(list.out) as { id: string; projects: string[] }[];
    expect(initial.map((item) => item.id)).toEqual(['default']);
    expect(initial[0]?.projects).toEqual(['demo']);

    const created = cli('portfolio', 'new', 'Mobile', '--description', 'Apps', '--mission', 'Ship mobile', '--json');
    expect(created.code).toBe(0);
    const mobile = JSON.parse(created.out) as { id: string; name: string };
    expect(mobile).toMatchObject({ id: 'mobile', name: 'Mobile' });

    const added = cli('portfolio', 'add-project', 'mobile', 'demo');
    expect(added.code).toBe(0);
    expect(added.out).toContain('Assigned demo to Mobile');

    expect(cli('budget', 'set', 'portfolio', 'Mobile', '10').code).toBe(0);
    expect(cli('budget', 'set', 'portfolio', 'ghost', '10').code).toBe(2);

    const show = cli('portfolio', 'show', 'mobile', '--json');
    expect(show.code).toBe(0);
    const detail = JSON.parse(show.out) as {
        projects: { name: string }[];
        missionGoal: { title: string };
        budgetStatus: { target: string; capUsd: number };
    };
    expect(detail.projects.map((p) => p.name)).toEqual(['demo']);
    expect(detail.missionGoal.title).toBe('Ship mobile');
    expect(detail.budgetStatus).toMatchObject({ target: 'mobile', capUsd: 10 });

    const human = cli('portfolio', 'show', 'mobile');
    expect(human.code).toBe(0);
    expect(human.out).toContain('Ship mobile');
    expect(human.out).toContain('demo');

    expect(cli('portfolio', 'delete', 'mobile').code).toBe(1);
    const removed = cli('portfolio', 'remove-project', 'mobile', 'demo');
    expect(removed.code).toBe(0);
    expect(removed.out).toContain('default portfolio');
    expect(cli('portfolio', 'delete', 'mobile').code).toBe(0);
    expect(cli('portfolio', 'show', 'mobile').code).toBe(1);
});
