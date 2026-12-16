import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let root: string;
let env: Record<string, string>;
const main = join(import.meta.dir, '..', 'src', 'main.ts');

beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-plan-cli-'));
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

function cli(extraEnv: Record<string, string>, ...args: string[]) {
    const proc = Bun.spawnSync(['bun', main, ...args], { env: { ...env, ...extraEnv }, cwd: root });
    return { code: proc.exitCode, out: proc.stdout.toString(), err: proc.stderr.toString() };
}

function git(repo: string, ...args: string[]) {
    return Bun.spawnSync(['git', '-C', repo, ...args])
        .stdout.toString()
        .trim();
}

function makeProject(name: string): string {
    const repo = join(root, name);
    mkdirSync(repo, { recursive: true });
    git(root, 'init', '-q', '-b', 'main', repo);
    git(repo, 'config', 'user.email', 't@e.com');
    git(repo, 'config', 'user.name', 't');
    expect(cli({}, 'init', repo).code).toBe(0);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'init');
    return repo;
}

test('plan runs the mock lead, prints drafts and records a pending approval', () => {
    const repo = makeProject('demo');
    makeProject('other');
    const mission = JSON.parse(cli({}, 'goal', 'new', 'Ship v1', '--json').out) as { id: number };
    const goal = JSON.parse(cli({}, 'goal', 'new', 'Auth', '-p', 'demo', '--json').out) as { id: number };
    expect(cli({}, 'issue', 'new', 'Existing setup', '-p', 'demo').code).toBe(0);

    const planned = cli({ AKOSO_MOCK: '1' }, 'plan', String(goal.id), '-p', 'demo', '--json');
    expect(planned.code).toBe(0);
    const result = JSON.parse(planned.out) as {
        goalId: number;
        project: string;
        approvalId: number;
        approval: { kind: string; status: string; subject: string; requestedBy: string };
        issues: {
            key: string;
            title: string;
            status: string;
            goalId: number;
            labels: string[];
            assignee: string | null;
            blockedBy: string[];
        }[];
    };
    expect(result.goalId).toBe(goal.id);
    expect(result.project).toBe('demo');
    expect(result.approval).toMatchObject({
        kind: 'plan',
        status: 'pending',
        subject: `goal:${goal.id}`,
        requestedBy: 'cli',
    });
    expect(result.issues.map((i) => i.key)).toEqual(['T-2', 'T-3', 'T-4']);
    expect(result.issues[0]).toMatchObject({
        status: 'backlog',
        goalId: goal.id,
        assignee: 'researcher',
        blockedBy: [],
    });
    expect(result.issues[0]?.labels.sort()).toEqual(['draft', 'research']);
    expect(result.issues[1]?.blockedBy).toEqual(['T-2']);
    expect(result.issues[2]?.blockedBy).toEqual(['T-3']);
    expect(git(repo, 'status', '--porcelain')).toBe('');

    // A readable summary lists keys, assignees, blockers and the approval id.
    const text = cli({ AKOSO_MOCK: '1' }, 'plan', String(goal.id), '-p', 'demo');
    expect(text.code).toBe(0);
    expect(text.out).toContain('draft issue');
    expect(text.out).toContain('T-5');
    expect(text.out).toContain('@researcher');
    expect(text.out).toContain('blocked by T-6');
    expect(text.out).toContain('approval #');

    // The mission spans two projects: ambiguous without --project, then works with it.
    const ambiguous = cli({ AKOSO_MOCK: '1' }, 'plan', String(mission.id));
    expect(ambiguous.code).toBe(1);
    expect(ambiguous.err).toContain('mission across');
    const missionPlan = cli({ AKOSO_MOCK: '1' }, 'plan', String(mission.id), '-p', 'other', '--json');
    expect(missionPlan.code).toBe(0);
    expect(JSON.parse(missionPlan.out)).toMatchObject({ goalId: mission.id, project: 'other' });
    expect(cli({}, 'plan', '999').code).toBe(1);
});
