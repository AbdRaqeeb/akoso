import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let root: string;
let env: Record<string, string>;
const main = join(import.meta.dir, '..', 'src', 'main.ts');

beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-routine-cli-'));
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
    mkdirSync(repo, { recursive: true });
    Bun.spawnSync(['git', '-C', repo, 'init', '-q', '-b', 'main']);
    Bun.spawnSync(['git', '-C', repo, 'config', 'user.email', 't@e.com']);
    Bun.spawnSync(['git', '-C', repo, 'config', 'user.name', 't']);
    const init = cli('init', repo);
    expect(init.code).toBe(0);
    return repo;
}

interface RoutineJson {
    id: number;
    project: string;
    name: string;
    cron: string;
    webhookSecret: string;
    assignee: string | null;
    enabled: boolean;
    lastRunAt: string | null;
    issueTemplate: {
        title: string;
        body: string;
        labels: string[];
        acceptance: string[];
        priority: number;
    };
}

test('routine CLI creates, lists, shows, edits, toggles, triggers and removes routines', () => {
    makeProject('demo');
    makeProject('other');

    const createdRaw = cli(
        'routine',
        'new',
        'Daily report',
        '-p',
        'demo',
        '--cron',
        '0 9 * * *',
        '--title',
        'Report {{payload.who}} for {{date}}',
        '--body',
        'Name {{payload.who}} day {{payload.meta.day}} missing {{payload.none}}',
        '--assignee',
        'builder',
        '--labels',
        'report,ops',
        '--acceptance',
        'Done,Checked',
        '--priority',
        '1',
        '--json'
    );
    expect(createdRaw.code).toBe(0);
    const created = JSON.parse(createdRaw.out) as RoutineJson;
    expect(created).toMatchObject({
        project: 'demo',
        name: 'Daily report',
        cron: '0 9 * * *',
        assignee: 'builder',
        enabled: true,
        lastRunAt: null,
        issueTemplate: {
            title: 'Report {{payload.who}} for {{date}}',
            body: 'Name {{payload.who}} day {{payload.meta.day}} missing {{payload.none}}',
            labels: ['report', 'ops'],
            acceptance: ['Done', 'Checked'],
            priority: 1,
        },
    });
    expect(created.webhookSecret).toMatch(/^[0-9a-f]{64}$/);

    // human output
    const createdHuman = cli('routine', 'new', 'Hourly check', '-p', 'demo', '--cron', '0 * * * *');
    expect(createdHuman.code).toBe(0);
    expect(createdHuman.out).toContain('Created routine');
    expect(createdHuman.out).toContain('Hourly check');
    expect(createdHuman.out).toContain('0 * * * *');

    // duplicate names and bad cron fail clearly
    const duplicate = cli('routine', 'new', 'Daily report', '-p', 'demo', '--cron', '0 9 * * *');
    expect(duplicate.code).toBe(1);
    expect(duplicate.err).toContain('already exists');
    const badCron = cli('routine', 'new', 'Bad cron', '-p', 'demo', '--cron', '61 * * * *');
    expect(badCron.code).toBe(1);
    expect(badCron.err).toContain('cron');
    expect(cli('routine', 'new', 'No cron', '-p', 'demo').code).not.toBe(0);
    expect(cli('routine', 'new', 'Bad template', '-p', 'demo', '--cron', '* * * * *', '--priority', '9').code).not.toBe(
        0
    );

    const list = cli('routine', 'list', '-p', 'demo', '--json');
    expect(list.code).toBe(0);
    const listed = JSON.parse(list.out) as RoutineJson[];
    expect(listed.map((r) => r.name).sort()).toEqual(['Daily report', 'Hourly check']);
    const listHuman = cli('routine', 'list', '--json');
    expect(listHuman.code).toBe(0);
    expect((JSON.parse(listHuman.out) as RoutineJson[]).length).toBe(2);

    const shown = cli('routine', 'show', 'Daily report', '--json');
    expect(shown.code).toBe(0);
    expect(JSON.parse(shown.out).webhookSecret).toBe(created.webhookSecret);
    const shownHuman = cli('routine', 'show', String(created.id), '-p', 'demo');
    expect(shownHuman.code).toBe(0);
    expect(shownHuman.out).toContain(`/hooks/routines/${created.id}`);
    expect(shownHuman.out).toContain(created.webhookSecret);
    expect(cli('routine', 'show', 'Ghost', '-p', 'demo').code).toBe(1);

    const edited = cli(
        'routine',
        'edit',
        String(created.id),
        '-p',
        'demo',
        '--name',
        'Daily summary',
        '--cron',
        '*/15 * * * *',
        '--body',
        'Updated {{payload.who}}',
        '--priority',
        '3',
        '--rotate-secret',
        '--json'
    );
    expect(edited.code).toBe(0);
    const editedJson = JSON.parse(edited.out) as RoutineJson;
    expect(editedJson).toMatchObject({
        id: created.id,
        name: 'Daily summary',
        cron: '*/15 * * * *',
        issueTemplate: {
            title: 'Report {{payload.who}} for {{date}}',
            body: 'Updated {{payload.who}}',
            labels: ['report', 'ops'],
            acceptance: ['Done', 'Checked'],
            priority: 3,
        },
    });
    expect(editedJson.webhookSecret).not.toBe(created.webhookSecret);

    const disabled = cli('routine', 'disable', 'Daily summary', '-p', 'demo', '--json');
    expect(disabled.code).toBe(0);
    expect((JSON.parse(disabled.out) as RoutineJson).enabled).toBe(false);
    const disabledTrigger = cli('routine', 'trigger', String(created.id), '-p', 'demo');
    expect(disabledTrigger.code).toBe(1);
    expect(disabledTrigger.err).toContain('disabled');

    const enabled = cli('routine', 'enable', String(created.id), '-p', 'demo');
    expect(enabled.code).toBe(0);
    expect(enabled.out).toContain('Enabled routine');

    const triggered = cli(
        'routine',
        'trigger',
        'Daily summary',
        '-p',
        'demo',
        '--payload',
        '{"who":"Ada","meta":{"day":"Wednesday"}}',
        '--now',
        '2030-12-16T10:04:00Z',
        '--json'
    );
    expect(triggered.code).toBe(0);
    const issue = JSON.parse(triggered.out) as {
        key: string;
        title: string;
        body: string;
        assignee: string;
        status: string;
        source: string;
        sourceRef: string;
        labels: string[];
        acceptance: string[];
        priority: number;
        routine: RoutineJson;
    };
    expect(issue).toMatchObject({
        key: 'T-1',
        title: 'Report Ada for 2030-12-16',
        body: 'Updated Ada',
        assignee: 'builder',
        status: 'todo',
        source: 'routine',
        sourceRef: `routine:${created.id}`,
        labels: ['ops', 'report'],
        acceptance: ['Done', 'Checked'],
        priority: 3,
    });
    expect(issue.routine.lastRunAt).toStartWith('2030-12-16T10:04:00');

    const fetched = cli('issue', 'show', 'T-1', '-p', 'demo', '--json');
    expect(fetched.code).toBe(0);
    expect(JSON.parse(fetched.out)).toMatchObject({
        key: 'T-1',
        title: 'Report Ada for 2030-12-16',
        body: 'Updated Ada',
        source: 'routine',
        assignee: 'builder',
        status: 'todo',
    });

    const humanTrigger = cli('routine', 'trigger', String(created.id), '-p', 'demo');
    expect(humanTrigger.code).toBe(0);
    expect(humanTrigger.out).toContain('T-2');

    // list without -p spans projects; duplicate names become ambiguous
    expect(cli('routine', 'new', 'Daily summary', '-p', 'other', '--cron', '* * * * *').code).toBe(0);
    const ambiguous = cli('routine', 'show', 'Daily summary');
    expect(ambiguous.code).toBe(2);
    expect(ambiguous.err).toContain('several');
    expect(cli('routine', 'show', 'Daily summary', '-p', 'other', '--json').code).toBe(0);

    const removed = cli('routine', 'remove', 'Daily summary', '-p', 'demo');
    expect(removed.code).toBe(0);
    expect(removed.out).toContain('Removed routine');
    expect(cli('routine', 'show', String(created.id), '-p', 'demo').code).toBe(1);
    expect(cli('routine', 'list', '-p', 'demo', '--json').out).not.toContain('Daily summary');

    const badPayload = cli('routine', 'trigger', 'Hourly check', '-p', 'demo', '--payload', 'not json');
    expect(badPayload.code).toBe(2);
    expect(badPayload.err).toContain('--payload');
});
