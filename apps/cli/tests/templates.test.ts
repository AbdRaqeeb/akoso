import { afterAll, beforeAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '@akoso/db';

let root: string;
let env: Record<string, string>;
const main = join(import.meta.dir, '..', 'src', 'main.ts');
const dbPath = () => join(root, 'cli.db');

beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-templates-cli-'));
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
    const proc = spawnSync('bun', [main, ...args], { env, cwd: root, encoding: 'utf8' });
    return { code: proc.status ?? 1, out: proc.stdout ?? '', err: proc.stderr ?? '' };
}

function cliWithInput(input: string, ...args: string[]) {
    const proc = spawnSync('bun', [main, ...args], { env, cwd: root, encoding: 'utf8', input });
    return { code: proc.status ?? 1, out: proc.stdout ?? '', err: proc.stderr ?? '' };
}

function git(cwd: string, ...args: string[]) {
    const proc = Bun.spawnSync(['git', '-C', cwd, ...args], { env });
    if (proc.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${proc.stderr.toString()}`);
    return proc.stdout.toString();
}

function writeSkill(dir: string, name: string, description: string, files: Record<string, string> = {}): void {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
        join(dir, 'SKILL.md'),
        ['---', `name: ${name}`, `description: ${description}`, '---', '', `# ${name}`].join('\n')
    );
    for (const [rel, text] of Object.entries(files)) {
        const file = join(dir, rel);
        mkdirSync(join(file, '..'), { recursive: true });
        writeFileSync(file, text);
    }
}

function makeProject(name: string): string {
    const repo = join(root, name);
    mkdirSync(join(repo, 'docs'), { recursive: true });
    git(root, 'init', '-q', '-b', 'main', repo);
    git(repo, 'config', 'user.email', 't@example.com');
    git(repo, 'config', 'user.name', 't');
    writeFileSync(join(repo, 'README.md'), '# app\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');
    const init = cli('init', repo);
    expect(init.code).toBe(0);
    return repo;
}

test('template export prints only JSON, never secrets, and import recreates the team in another project', () => {
    const alpha = makeProject('alpha');
    const beta = makeProject('beta');

    writeFileSync(
        join(alpha, '.akoso', 'agents', 'reviewer.md'),
        [
            '---',
            'role: verifier',
            'runner: mock',
            'model: model-r',
            'skills: [shared-cli]',
            'manager: lead',
            'timeout_min: 18',
            'heartbeat: 20',
            'wake_on: [assigned]',
            '---',
            '',
            'Review the change.',
        ].join('\n')
    );
    writeSkill(join(alpha, '.akoso', 'skills', 'repo-cli'), 'repo-cli', 'Repo skill', {
        'references/notes.md': 'Notes.',
    });
    writeSkill(join(root, 'config', 'akoso', 'skills', 'shared-cli'), 'shared-cli', 'Shared skill');

    const secretValue = 'CLI_TEMPLATE_SECRET_VALUE_987654';
    const setSecret = cliWithInput(secretValue, 'secret', 'set', 'API_KEY', '-p', 'alpha');
    expect(setSecret.code).toBe(0);

    const routine = cli(
        'routine',
        'new',
        'Daily',
        '--cron',
        '0 9 * * *',
        '--title',
        'Daily report {{date}}',
        '--body',
        'Check everything',
        '--assignee',
        'reviewer',
        '-p',
        'alpha',
        '--json'
    );
    expect(routine.code).toBe(0);
    const routineData = JSON.parse(routine.out) as { id: number; webhookSecret: string };
    expect(cli('config', 'alpha', 'policy', '{"security":["reviewer","verifier"]}').code).toBe(0);
    expect(cli('budget', 'set', 'project', 'alpha', '25').code).toBe(0);
    expect(cli('budget', 'set', 'agent', 'reviewer', '5').code).toBe(0);

    const exported = cli('template', 'export', '-p', 'alpha');
    expect(exported.code).toBe(0);
    expect(exported.err).toBe('');
    const raw = exported.out;
    // stdout is pure JSON suitable for redirection.
    const parsed = JSON.parse(raw) as {
        version: number;
        agents: { name: string; heartbeat: number; wake_on: string[] }[];
        skills: { name: string; files: Record<string, string> }[];
        routines: { name: string; cron: string }[];
        policy: Record<string, string[]>;
        budgets: { scope: string; target: string; monthlyCapUsd: number; enabled: boolean }[];
    };
    expect(parsed.version).toBe(1);
    expect(parsed.agents.find((agent) => agent.name === 'reviewer')).toMatchObject({
        heartbeat: 20,
        wake_on: ['assigned'],
    });
    expect(parsed.skills.map((skill) => skill.name).sort()).toEqual(['repo-cli', 'shared-cli']);
    expect(parsed.skills.find((skill) => skill.name === 'repo-cli')?.files['references/notes.md']).toBe('Notes.');
    expect(parsed.routines).toHaveLength(1);
    expect(parsed.routines[0]).toMatchObject({ name: 'Daily', cron: '0 9 * * *' });
    expect(parsed.policy).toEqual({ security: ['reviewer', 'verifier'] });
    expect(parsed.budgets).toEqual([
        { scope: 'agent', target: 'reviewer', monthlyCapUsd: 5, enabled: true },
        { scope: 'project', target: 'alpha', monthlyCapUsd: 25, enabled: true },
    ]);

    const db = openDb(dbPath());
    const stored = db.query('SELECT ciphertext, iv FROM secrets WHERE project = ?').get('alpha') as {
        ciphertext: string;
        iv: string;
    };
    db.close(true);
    expect(raw).not.toContain(secretValue);
    expect(raw).not.toContain(stored.ciphertext);
    expect(raw).not.toContain(stored.iv);
    expect(raw).not.toContain(routineData.webhookSecret);
    expect(raw).not.toContain('webhookSecret');

    const teamFile = join(root, 'team.json');
    writeFileSync(teamFile, raw);
    const imported = cli('template', 'import', teamFile, '-p', 'beta');
    expect(imported.code).toBe(0);
    expect(imported.out).toContain('Imported template into beta');
    expect(imported.out).toContain('agents');
    expect(imported.out).toContain('reviewer');

    expect(readFileSync(join(beta, '.akoso', 'agents', 'reviewer.md'), 'utf8')).toContain('Review the change.');
    expect(readFileSync(join(beta, '.akoso', 'skills', 'repo-cli', 'references', 'notes.md'), 'utf8')).toBe('Notes.');
    expect(existsSync(join(beta, '.akoso', 'skills', 'shared-cli', 'SKILL.md'))).toBe(true);
    const config = JSON.parse(readFileSync(join(beta, '.akoso', 'config.json'), 'utf8')) as {
        policy: Record<string, string[]>;
    };
    expect(config.policy).toEqual({ security: ['reviewer', 'verifier'] });

    const routineJson = cli('routine', 'list', '-p', 'beta', '--json');
    expect(routineJson.code).toBe(0);
    const betaRoutines = JSON.parse(routineJson.out) as { name: string; webhookSecret: string; cron: string }[];
    expect(betaRoutines).toHaveLength(1);
    expect(betaRoutines[0]?.name).toBe('Daily');
    expect(betaRoutines[0]?.cron).toBe('0 9 * * *');
    expect(betaRoutines[0]?.webhookSecret).not.toBe(routineData.webhookSecret);

    const budgets = JSON.parse(cli('budget', 'list', '--json').out) as {
        scope: string;
        target: string;
        monthlyCapUsd: number;
    }[];
    expect(
        budgets
            .filter((budget) => budget.target === 'beta' || budget.target === 'reviewer')
            .map((budget) => `${budget.scope}:${budget.target}:${budget.monthlyCapUsd}`)
            .sort()
    ).toEqual(['agent:reviewer:5', 'project:beta:25']);

    expect(cli('secret', 'list', '-p', 'beta', '--json').out).toBe('[]\n');

    const history = JSON.parse(cli('config', 'history', '-p', 'beta', '--json').out) as {
        target: string;
        path: string;
        who: string;
    }[];
    expect(
        history.some(
            (entry) => entry.target === 'agent' && entry.who === 'cli' && entry.path.includes('.akoso/agents/')
        )
    ).toBe(true);
    expect(history.some((entry) => entry.target === 'config' && entry.path === '.akoso/config.json')).toBe(true);

    // Importing from stdin works too.
    const viaStdin = cliWithInput(raw, 'template', 'import', '-', '-p', 'alpha', '--json');
    expect(viaStdin.code).toBe(0);
    const summary = JSON.parse(viaStdin.out) as { project: string; routines: { updated: string[] } };
    expect(summary.project).toBe('alpha');
    expect(summary.routines.updated).toEqual(['Daily']);
});

test('template CLI rejects bad JSON, unknown versions and traversal paths with clear errors', () => {
    const badJson = join(root, 'bad.json');
    writeFileSync(badJson, '{ not json');
    const bad = cli('template', 'import', badJson, '-p', 'beta');
    expect(bad.code).not.toBe(0);
    expect(bad.err).toContain('not valid JSON');
    expect(bad.err).not.toContain('    at ');

    const unknown = join(root, 'unknown.json');
    writeFileSync(
        unknown,
        JSON.stringify({ version: 99, agents: [], skills: [], routines: [], policy: {}, budgets: [] })
    );
    const unknownRes = cli('template', 'import', unknown, '-p', 'beta');
    expect(unknownRes.code).not.toBe(0);
    expect(unknownRes.err).toContain('unsupported template version 99');

    const traversal = join(root, 'traversal.json');
    writeFileSync(
        traversal,
        JSON.stringify({
            version: 1,
            agents: [],
            skills: [{ name: 'evil', files: { 'SKILL.md': '---\nname: evil\n---\nBody', '../escape.txt': 'no' } }],
            routines: [],
            policy: {},
            budgets: [],
        })
    );
    const traversalRes = cli('template', 'import', traversal, '-p', 'beta');
    expect(traversalRes.code).not.toBe(0);
    expect(traversalRes.err).toContain('..');
    expect(existsSync(join(root, 'escape.txt'))).toBe(false);

    const missingFile = cli('template', 'import', join(root, 'nope.json'), '-p', 'beta');
    expect(missingFile.code).not.toBe(0);
    expect(missingFile.err).toContain('could not read template file');

    expect(cli('template', '--help').code).toBe(0);
    const noProject = cli('template', 'export', '-p', 'ghost');
    expect(noProject.code).not.toBe(0);
    expect(noProject.err).toContain('unknown project');
});
