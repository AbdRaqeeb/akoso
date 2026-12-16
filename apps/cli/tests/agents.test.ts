import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let root: string;
let env: Record<string, string>;
const main = join(import.meta.dir, '..', 'src', 'main.ts');

beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-agents-cli-'));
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

function cliIn(cwd: string, ...args: string[]) {
    const proc = Bun.spawnSync(['bun', main, ...args], { env, cwd });
    return { code: proc.exitCode, out: proc.stdout.toString(), err: proc.stderr.toString() };
}

function git(cwd: string, ...args: string[]) {
    Bun.spawnSync(['git', '-C', cwd, ...args]);
}

test('agents lists and shows the default team from init, plus custom files', () => {
    const repo = join(root, 'team');
    mkdirSync(join(repo, 'docs'), { recursive: true });
    git(root, 'init', '-q', '-b', 'main', repo);
    git(repo, 'config', 'user.email', 't@e.com');
    git(repo, 'config', 'user.name', 't');
    writeFileSync(join(repo, 'docs', 'PLAN.md'), '- [ ] **T1.1 First** — go\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');

    const init = cli('init', repo);
    expect(init.code).toBe(0);
    expect(init.out).toContain('.akoso/agents/builder.md');
    expect(existsSync(join(repo, '.akoso', 'agents', 'builder.md'))).toBe(true);
    expect(existsSync(join(repo, '.akoso', 'agents', 'verifier.md'))).toBe(true);
    expect(existsSync(join(repo, '.akoso', 'agents', 'researcher.md'))).toBe(true);

    const list = cliIn(repo, 'agents');
    expect(list.code).toBe(0);
    expect(list.out).toContain('builder');
    expect(list.out).toContain('verifier');
    expect(list.out).toContain('researcher');
    expect(list.out).toContain('claude');
    expect(list.out).toContain('opencode');
    expect(list.out).toContain('active');
    expect(list.out).toContain('.akoso/agents/builder.md');

    const shown = cli('agents', 'show', 'builder', '-p', 'team');
    expect(shown.code).toBe(0);
    expect(shown.out).toContain('role');
    expect(shown.out).toContain('timeout_min');
    expect(shown.out).toContain('60');
    expect(shown.out).toContain('Instructions:');
    expect(shown.out).toContain('AGENTS.md');

    mkdirSync(join(repo, '.akoso', 'agents'), { recursive: true });
    writeFileSync(
        join(repo, '.akoso', 'agents', 'reviewer.md'),
        [
            '---',
            'role: verifier',
            'runner: mock',
            'model: review-model',
            'skills: [security, api]',
            'manager: builder',
            'timeout_min: 25',
            '---',
            '',
            'Review carefully for security bugs.',
            '',
        ].join('\n')
    );
    const withCustom = cli('agents', '-p', 'team');
    expect(withCustom.code).toBe(0);
    expect(withCustom.out).toContain('reviewer');
    expect(withCustom.out).toContain('mock:review-model');
    expect(withCustom.out).toContain('manager builder');
    expect(withCustom.out).toContain('skills security, api');

    const custom = cli('agents', 'show', 'reviewer', '-p', 'team', '--json');
    expect(custom.code).toBe(0);
    const parsed = JSON.parse(custom.out) as {
        name: string;
        timeoutMin: number;
        instructions: string;
        skills: string[];
    };
    expect(parsed).toMatchObject({
        name: 'reviewer',
        role: 'verifier',
        runner: 'mock',
        model: 'review-model',
        skills: ['security', 'api'],
        manager: 'builder',
        timeoutMin: 25,
        instructions: 'Review carefully for security bugs.',
    });

    const missing = cli('agents', 'show', 'ghost', '-p', 'team');
    expect(missing.code).toBe(1);
    expect(missing.err).toContain('no agent ghost');
});

test('agents falls back to legacy config agents and lets files win', () => {
    const repo = join(root, 'legacy');
    mkdirSync(join(repo, '.akoso'), { recursive: true });
    git(root, 'init', '-q', '-b', 'main', repo);
    git(repo, 'config', 'user.email', 't@e.com');
    git(repo, 'config', 'user.name', 't');
    writeFileSync(
        join(repo, '.akoso', 'config.json'),
        JSON.stringify({
            project: 'legacy',
            base_branch: 'main',
            tasks: { source: 'native', file: '' },
            agents: { builder: { runner: 'mock', model: 'legacy-model', timeout_min: 30 } },
        })
    );
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');
    expect(cli('add', repo, '--name', 'legacy').code).toBe(0);

    const fallback = cli('agents', '-p', 'legacy');
    expect(fallback.code).toBe(0);
    expect(fallback.out).toContain('mock:legacy-model');
    expect(fallback.out).toContain('(config.json)');
    expect(fallback.out).toContain('verifier');

    mkdirSync(join(repo, '.akoso', 'agents'), { recursive: true });
    writeFileSync(
        join(repo, '.akoso', 'agents', 'builder.md'),
        '---\nrole: builder\nrunner: mock\nmodel: file-model\nskills: []\ntimeout_min: 15\n---\nFile wins.\n'
    );
    const overridden = cli('agents', 'show', 'builder', '-p', 'legacy');
    expect(overridden.code).toBe(0);
    expect(overridden.out).toContain('file-model');
    expect(overridden.out).toContain('File wins.');
    const list = cli('agents', '-p', 'legacy');
    expect(list.out).not.toContain('legacy-model');
    expect(list.out.match(/^builder\s/gm)).toHaveLength(1);
});
