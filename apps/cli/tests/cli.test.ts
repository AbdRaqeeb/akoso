import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let root: string;
let env: Record<string, string>;
const main = join(import.meta.dir, '..', 'src', 'main.ts');

beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-cli-'));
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

test('init, projects, config get/set, remove', () => {
    const repo = join(root, 'demo');
    mkdirSync(join(repo, 'docs'), { recursive: true });
    git(root, 'init', '-q', '-b', 'main', repo);
    writeFileSync(join(repo, 'docs', 'PLAN.md'), '- [ ] **M1.1 First** — go\n');
    git(repo, '-c', 'user.email=t@e.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');

    const init = cli('init', repo);
    expect(init.code).toBe(0);
    expect(init.out).toContain('Initialised demo');
    expect(init.out).toContain('markdown (docs/PLAN.md)');

    expect(cli('projects').out).toContain('demo');
    expect(JSON.parse(cli('projects', '--json').out)[0].name).toBe('demo');

    expect(cli('config', 'demo', 'limits.builders', '3').code).toBe(0);
    expect(cli('config', 'demo', 'limits.builders').out.trim()).toBe('3');
    expect(JSON.parse(readFileSync(join(repo, '.akoso', 'config.json'), 'utf8')).limits.builders).toBe(3);

    expect(cli('config', 'demo', 'no.such.key').code).toBe(1);
    expect(cli('remove', 'demo').code).toBe(0);
    expect(cli('projects').out).toContain('No projects yet');
});

test('friendly errors, no stack traces', () => {
    const unknown = cli('config', 'ghost');
    expect(unknown.code).toBe(2);
    expect(unknown.err).toContain('unknown project: ghost');
    const notRepo = cli('add', root);
    expect(notRepo.code).toBe(1);
    expect(notRepo.err).toContain('not a git repository');
    expect(notRepo.err).not.toContain('    at ');
    expect(cli('nonsense').code).toBe(2);
    expect(cli('--version').out.trim()).toBe('akoso 1.0.0');
    expect(cli('version').out.trim()).toBe('akoso 1.0.0');
});

test('issue commands', () => {
    const repo = join(root, 'issues-repo');
    git(root, 'init', '-q', '-b', 'main', repo);
    git(repo, '-c', 'user.email=t@e.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
    expect(cli('init', repo).code).toBe(0);
    const p = ['-p', 'issues-repo'];
    expect(
        cli('issue', 'new', 'Set up auth', ...p, '--priority', 'high', '--label', 'api', '--accept', 'login works').out
    ).toContain('Created T-1');
    expect(cli('issue', 'new', 'Profile page', ...p, '--blocked-by', 'T-1').out).toContain('Created T-2');
    expect(cli('issue', 'next', ...p).out).toContain('T-1');
    const list = cli('issue', 'list', ...p).out;
    expect(list).toContain('T-1');
    expect(list).toContain('waits on T-1');
    expect(cli('issue', 'comment', 'T-1', 'Use', 'sessions', ...p, '--author', 'me').code).toBe(0);
    const topComment = cli('comment', 'T-1', 'A', 'human', 'reply', ...p, '--author', 'me');
    expect(topComment.code).toBe(0);
    expect(topComment.out).toContain('Commented on T-1');
    const shown = cli('issue', 'show', 'T-1', ...p).out;
    expect(shown).toContain('priority high');
    expect(shown).toContain('login works');
    expect(shown).toContain('me: Use sessions');
    expect(shown).toContain('me: A human reply');
    expect(cli('issue', 'close', 'T-1', ...p).out).toContain('T-1 is done');
    expect(cli('issue', 'next', ...p).out).toContain('T-2');
    expect(cli('issue', 'edit', 'T-2', ...p, '--status', 'in_review', '--assignee', 'verifier').out).toContain(
        '@verifier'
    );
    expect(JSON.parse(cli('issue', 'list', ...p, '--all', '--json').out)).toHaveLength(2);
    const loop = cli('issue', 'edit', 'T-1', ...p, '--blocked-by', 'T-2');
    expect(loop.code).toBe(1);
    expect(loop.err).toContain('loop');
    const bad = cli('issue', 'edit', 'T-9', ...p, '--title', 'x');
    expect(bad.code).toBe(1);
    expect(bad.err).toContain('no issue T-9');
});

test('start, pause and verify', () => {
    const repo = join(root, 'auto');
    mkdirSync(join(repo, 'docs'), { recursive: true });
    git(root, 'init', '-q', '-b', 'main', repo);
    git(repo, 'config', 'user.email', 't@e.com');
    git(repo, 'config', 'user.name', 't');
    writeFileSync(join(repo, 'docs', 'PLAN.md'), '- [ ] **M1.1 First** — go\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');
    expect(cli('init', repo).code).toBe(0);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'akoso config');

    const on = cli('start', 'auto');
    expect(on.code).toBe(0);
    expect(on.out).toContain('Autopilot on');
    expect(JSON.parse(readFileSync(join(repo, '.akoso', 'config.json'), 'utf8')).limits.autopilot).toBe(true);
    const commit = Bun.spawnSync(['git', '-C', repo, 'log', '-1', '--format=%s']);
    expect(commit.stdout.toString().trim()).toBe('chore: update akoso config');

    const off = cli('pause', 'auto');
    expect(off.code).toBe(0);
    expect(off.out).toContain('Autopilot off');
    expect(cli('config', 'auto', 'limits.autopilot').out.trim()).toBe('false');

    const none = cli('verify', 'T-1', '-p', 'auto');
    expect(none.code).toBe(1);
    expect(none.err).toContain('no run for T-1');
    expect(cli('supervise', '--once').code).toBe(0);
});
