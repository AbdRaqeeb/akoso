import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let root: string;
let env: Record<string, string>;
const main = join(import.meta.dir, '..', 'src', 'main.ts');

beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-goal-cli-'));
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

function makeProject(name: string): string {
    const repo = join(root, name);
    mkdirSync(repo, { recursive: true });
    git(root, 'init', '-q', '-b', 'main', repo);
    git(repo, 'config', 'user.email', 't@e.com');
    git(repo, 'config', 'user.name', 't');
    expect(cli('init', repo).code).toBe(0);
    return repo;
}

test('goal new creates the mission then project goals; list/show/link report progress and chain', () => {
    makeProject('demo');
    makeProject('other');

    const missionRaw = cli('goal', 'new', 'Ship v1', '--body', 'Reliable product', '--owner', 'builder', '--json');
    expect(missionRaw.code).toBe(0);
    const mission = JSON.parse(missionRaw.out) as {
        id: number;
        project: string | null;
        parentId: number | null;
        title: string;
        ownerAgent: string | null;
        status: string;
    };
    expect(mission).toMatchObject({
        project: null,
        parentId: null,
        title: 'Ship v1',
        ownerAgent: 'builder',
        status: 'active',
    });

    const second = cli('goal', 'new', 'Another mission');
    expect(second.code).toBe(1);
    expect(second.err).toContain('mission already exists');

    const badMission = cli('goal', 'new', 'Bad', '--parent', String(mission.id));
    expect(badMission.code).toBe(1);
    expect(badMission.err).toContain('cannot have a parent');

    const auth = JSON.parse(cli('goal', 'new', 'Auth', '-p', 'demo', '--body', 'Login works', '--json').out) as {
        id: number;
        parentId: number;
    };
    expect(missionRaw.out).toContain('Ship v1');
    expect(auth.parentId).toBe(mission.id);

    const login = cli('goal', 'new', 'Login', '-p', 'demo', '--parent', String(auth.id), '--status', 'paused');
    expect(login.code).toBe(0);
    expect(login.out).toContain('Login');
    const loginId = Number(/#(\d+) /.exec(login.out)?.[1]);

    const otherGoal = JSON.parse(cli('goal', 'new', 'Other goal', '-p', 'other', '--json').out) as { id: number };
    expect(cli('goal', 'new', 'Wrong parent', '-p', 'other', '--parent', String(auth.id)).code).toBe(1);
    expect(cli('goal', 'new', 'Bad status', '-p', 'demo', '--status', 'nope').code).toBe(1);

    expect(cli('issue', 'new', 'Build login', '-p', 'demo').out).toContain('Created T-1');
    expect(cli('issue', 'new', 'Finish auth', '-p', 'demo').out).toContain('Created T-2');
    expect(cli('issue', 'new', 'Other task', '-p', 'other').out).toContain('Created T-1');
    expect(cli('issue', 'close', 'T-2', '-p', 'demo').code).toBe(0);

    const linked = cli('goal', 'link', 'T-1', String(loginId), '-p', 'demo', '--json');
    expect(linked.code).toBe(0);
    expect(JSON.parse(linked.out).goalId).toBe(loginId);
    // T-2 resolves uniquely to demo even without -p.
    expect(cli('goal', 'link', 'T-2', String(auth.id)).code).toBe(0);
    const ambiguous = cli('goal', 'link', 'T-1', String(auth.id));
    expect(ambiguous.code).toBe(2);
    expect(ambiguous.err).toContain('multiple projects');
    expect(cli('goal', 'link', 'T-1', String(auth.id), '-p', 'other').code).toBe(1);
    expect(cli('goal', 'link', 'T-9', String(auth.id), '-p', 'demo').code).toBe(1);
    expect(cli('goal', 'link', 'T-2', '999', '-p', 'demo').code).toBe(1);

    const list = cli('goal', 'list');
    expect(list.code).toBe(0);
    expect(list.out).toContain('Ship v1');
    expect(list.out).toContain('mission');
    expect(list.out).toContain('Auth');
    expect(list.out).toContain('0/1 (0%)');
    expect(list.out).toContain('1/2 (50%)');
    expect(list.out).toContain('Other goal');

    const demoList = JSON.parse(cli('goal', 'list', '-p', 'demo', '--json').out) as {
        id: number;
        progress: { done: number; total: number; percent: number };
        children: {
            id: number;
            title: string;
            progress: { done: number; total: number; percent: number };
            children: { id: number }[];
        }[];
    }[];
    expect(demoList).toHaveLength(1);
    expect(demoList[0]?.id).toBe(mission.id);
    expect(demoList[0]?.progress).toEqual({ done: 1, total: 2, percent: 50 });
    expect(demoList[0]?.children.map((c) => c.title)).toEqual(['Auth']);
    expect(demoList[0]?.children[0]?.children[0]?.id).toBe(loginId);

    const shown = cli('goal', 'show', String(loginId));
    expect(shown.code).toBe(0);
    expect(shown.out).toContain('Ship v1');
    expect(shown.out).toContain('Auth');
    expect(shown.out).toContain('T-1');
    expect(shown.out).toContain('0/1 (0%)');

    const detail = JSON.parse(cli('goal', 'show', String(loginId), '--json').out) as {
        chain: { id: number }[];
        issues: { key: string }[];
        progress: { done: number; total: number; percent: number };
    };
    expect(detail.chain.map((g) => g.id)).toEqual([mission.id, auth.id, loginId]);
    expect(detail.issues.map((i) => i.key)).toEqual(['T-1']);
    expect(detail.progress).toEqual({ done: 0, total: 1, percent: 0 });
    expect(cli('goal', 'show', '999').code).toBe(1);
    expect(cli('goal', 'list', '--json').out).toContain(String(otherGoal.id));
});
