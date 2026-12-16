import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { updateSettings } from '@akoso/config';
import { newApprovalRepository, newConfigHistoryService } from '@akoso/core';
import { openDb } from '@akoso/db';

let root: string;
let env: Record<string, string>;
const main = join(import.meta.dir, '..', 'src', 'main.ts');
const dbPath = () => join(root, 'cli.db');

beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-config-history-cli-'));
    env = {
        ...(process.env as Record<string, string>),
        XDG_CONFIG_HOME: join(root, 'config'),
        XDG_DATA_HOME: join(root, 'data'),
        XDG_STATE_HOME: join(root, 'state'),
        LOCALAPPDATA: join(root, 'local'),
        AKOSO_DB: dbPath(),
    };
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function cli(...args: string[]) {
    const proc = Bun.spawnSync(['bun', main, ...args], { env, cwd: root });
    return { code: proc.exitCode, out: proc.stdout.toString(), err: proc.stderr.toString() };
}

function withDb<T>(fn: (db: ReturnType<typeof openDb>) => T): T {
    const db = openDb(dbPath());
    try {
        return fn(db);
    } finally {
        db.close(true);
    }
}

function makeProject(name: string): string {
    const repo = join(root, name);
    mkdirSync(join(repo, 'docs'), { recursive: true });
    Bun.spawnSync(['git', '-C', repo, 'init', '-q', '-b', 'main']);
    Bun.spawnSync(['git', '-C', repo, 'config', 'user.email', 't@example.com']);
    Bun.spawnSync(['git', '-C', repo, 'config', 'user.name', 't']);
    writeFileSync(join(repo, 'README.md'), '# app\n');
    Bun.spawnSync(['git', '-C', repo, 'add', '.']);
    Bun.spawnSync(['git', '-C', repo, 'commit', '-q', '-m', 'init']);
    expect(cli('init', repo).code).toBe(0);
    return repo;
}

interface Entry {
    id: number;
    project: string | null;
    target: string;
    path: string;
    snapshot: string;
    previous: string | null;
    diff: string;
    who: string | null;
    action: string;
    message: string;
    createdAt: string;
}

function history(project: string): Entry[] {
    const res = cli('config', 'history', '-p', project, '--json');
    expect(res.code).toBe(0);
    return JSON.parse(res.out) as Entry[];
}

test('config writes record history, history lists entries, rollback restores and records itself', () => {
    const repo = makeProject('demo');

    // init itself records the config and each default agent file.
    const initial = history('demo');
    expect(initial.some((e) => e.target === 'config' && e.path === '.akoso/config.json' && e.who === 'cli')).toBe(true);
    expect(
        initial
            .filter((e) => e.target === 'agent')
            .map((e) => e.path)
            .sort()
    ).toEqual([
        '.akoso/agents/builder.md',
        '.akoso/agents/lead.md',
        '.akoso/agents/researcher.md',
        '.akoso/agents/verifier.md',
    ]);
    const configInit = initial.find((e) => e.target === 'config');
    expect(configInit?.previous).toBeNull();
    expect(configInit?.snapshot).toContain('"project": "demo"');
    expect(configInit?.diff).toContain('--- /dev/null');

    // setConfigKey records config + matching agent file.
    expect(cli('config', 'demo', 'limits.fix_rounds', '5').code).toBe(0);
    let entries = history('demo');
    const five = entries.find((e) => e.target === 'config' && e.snapshot.includes('"fix_rounds": 5'));
    expect(five).toBeTruthy();
    expect(five?.who).toBe('cli');
    expect(five?.diff).toMatch(/-\s+"fix_rounds": 2/);
    expect(five?.diff).toMatch(/\+\s+"fix_rounds": 5/);
    expect(JSON.parse(five?.snapshot ?? '{}').limits.fix_rounds).toBe(5);

    expect(cli('config', 'demo', 'agents.builder.model', 'model-one').code).toBe(0);
    entries = history('demo');
    const oneAgent = entries.find((e) => e.target === 'agent' && e.snapshot.includes('model: model-one'));
    expect(oneAgent).toBeTruthy();
    if (!oneAgent) throw new Error('expected agent history entry');
    expect(oneAgent?.path).toBe('.akoso/agents/builder.md');
    expect(oneAgent?.diff).toContain('+model: model-one');

    // Human history output shows the entry and a diff preview.
    const human = cli('config', 'history', '-p', 'demo');
    expect(human.code).toBe(0);
    expect(human.out).toContain('.akoso/agents/builder.md');
    expect(human.out).toContain('cli');
    expect(human.out).toContain('+model: model-one');

    // Roll back an agent snapshot.
    expect(cli('config', 'demo', 'agents.builder.model', 'model-two').code).toBe(0);
    const rolledAgent = cli('config', 'rollback', String(oneAgent.id), '--json');
    expect(rolledAgent.code).toBe(0);
    const result = JSON.parse(rolledAgent.out) as { entry: Entry; restored: Entry };
    expect(result.restored.id).toBe(oneAgent.id);
    expect(result.entry).toMatchObject({
        project: 'demo',
        target: 'agent',
        path: '.akoso/agents/builder.md',
        who: 'cli',
    });
    expect(result.entry.action).toContain(`rollback of history #${oneAgent.id}`);
    expect(readFileSync(join(repo, '.akoso', 'agents', 'builder.md'), 'utf8')).toContain('model: model-one');
    entries = history('demo');
    expect(entries[0]?.id).toBe(result.entry.id);

    // Roll back a config snapshot (fix_rounds back to 5).
    const sevenRes = cli('config', 'demo', 'limits.fix_rounds', '7');
    expect(sevenRes.code).toBe(0);
    const rolledConfig = cli('config', 'rollback', String(five?.id));
    expect(rolledConfig.code).toBe(0);
    expect(rolledConfig.out).toContain(`Rolled back #${five?.id}`);
    expect(JSON.parse(readFileSync(join(repo, '.akoso', 'config.json'), 'utf8')).limits.fix_rounds).toBe(5);

    // Human rollback output also works; errors are clear.
    const missing = cli('config', 'rollback', '9999');
    expect(missing.code).toBe(1);
    expect(missing.err).toContain('no config history entry 9999');
    const badId = cli('config', 'rollback', 'nope');
    expect(badId.code).toBe(2);
    expect(badId.err).toContain('positive number');
    const unknown = cli('config', 'history', '-p', 'ghost');
    expect(unknown.code).toBe(2);
    expect(unknown.err).toContain('unknown project: ghost');
});

test('history without -p includes project and global settings entries; CLI approvals record agent files', () => {
    const repo = makeProject('other');
    expect(existsSync(join(repo, '.akoso', 'config.json'))).toBe(true);

    withDb((db) => {
        const history = newConfigHistoryService({ db });
        updateSettings({ retention: { runs_days: 11 } }, { history, actor: 'admin', project: null });
    });

    const all = cli('config', 'history', '--json');
    expect(all.code).toBe(0);
    const entries = JSON.parse(all.out) as Entry[];
    expect(entries.some((e) => e.project === 'other')).toBe(true);
    expect(entries.some((e) => e.project === null && e.target === 'settings' && e.path === 'settings.json')).toBe(true);

    const id = withDb((db) => {
        return newApprovalRepository({ DB: db }).create({
            project: 'other',
            kind: 'agent',
            subject: 'agent:helper',
            payload: {
                name: 'helper',
                role: 'builder',
                runner: 'mock',
                model: 'm',
                instructions: 'Help carefully.',
            },
        }).id;
    });
    expect(cli('approve', String(id), '--json').code).toBe(0);
    expect(existsSync(join(repo, '.akoso', 'agents', 'helper.md'))).toBe(true);
    const helper = history('other').find((e) => e.path === '.akoso/agents/helper.md');
    expect(helper).toMatchObject({ target: 'agent', who: 'cli', previous: null });
    expect(helper?.action).toBe('create agent helper');
    expect(helper?.message).toContain(`approval #${id}`);

    // Renaming a project moves its history with it and records the config write under the new name.
    const renamed = cli('rename', 'other', 'renamed');
    expect(renamed.code).toBe(0);
    const moved = history('renamed');
    expect(moved.some((e) => e.path === '.akoso/agents/helper.md')).toBe(true);
    expect(
        moved.some((e) => e.target === 'config' && e.who === 'cli' && e.snapshot.includes('"project": "renamed"'))
    ).toBe(true);
    expect(withDb((db) => newConfigHistoryService({ db }).list({ project: 'other' }))).toEqual([]);
});
