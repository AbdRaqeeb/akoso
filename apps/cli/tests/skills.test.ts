import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let root: string;
let env: Record<string, string>;
const main = join(import.meta.dir, '..', 'src', 'main.ts');

beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-skills-cli-'));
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

function git(cwd: string, ...args: string[]) {
    const proc = Bun.spawnSync(['git', '-C', cwd, ...args], { env });
    if (proc.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${proc.stderr.toString()}`);
    return proc.stdout.toString();
}

function writeSkill(dir: string, name: string, description: string): void {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
        join(dir, 'SKILL.md'),
        ['---', `name: ${name}`, `description: ${description}`, '---', '', `# ${name}`].join('\n')
    );
}

test('skills add/list/remove with a local path and friendly errors', () => {
    const source = join(root, 'fixture-skill');
    writeSkill(source, 'demo', 'Demo skill');

    const added = cli('skills', 'add', source);
    expect(added.code).toBe(0);
    expect(added.out).toContain('Added skill "demo"');
    expect(added.out).toContain('skills');

    const list = cli('skills', 'list');
    expect(list.code).toBe(0);
    expect(list.out).toContain('demo');
    expect(list.out).toContain('shared');
    expect(list.out).toContain('Demo skill');

    const json = cli('skills', 'list', '--json');
    expect(json.code).toBe(0);
    const parsed = JSON.parse(json.out) as { name: string; source: string; path: string }[];
    expect(parsed.find((skill) => skill.name === 'demo')).toMatchObject({ source: 'shared' });
    expect(parsed[0]?.path).toContain(join('config', 'akoso', 'skills', 'demo'));

    const duplicate = cli('skills', 'add', source);
    expect(duplicate.code).toBe(1);
    expect(duplicate.err).toContain('already exists');
    expect(duplicate.err).not.toContain('    at ');

    const forced = cli('skills', 'add', source, '--force', '--name', 'renamed', '--json');
    expect(forced.code).toBe(0);
    expect(JSON.parse(forced.out)).toMatchObject({ name: 'renamed', source: 'shared' });

    const removed = cli('skills', 'remove', 'renamed');
    expect(removed.code).toBe(0);
    expect(removed.out).toContain('Removed skill "renamed"');
    const missing = cli('skills', 'remove', 'renamed');
    expect(missing.code).toBe(1);
    expect(missing.err).toContain('no shared skill "renamed"');
    expect(cli('skills', 'remove', '../escape').code).toBe(1);
    expect(cli('skills', 'add', join(root, 'nope')).code).toBe(1);
});

test('skills add clones a local file:// git URL and list shows repo skills for a project', () => {
    const work = join(root, 'git-source');
    mkdirSync(work, { recursive: true });
    git(work, 'init', '-q', '-b', 'main');
    git(work, 'config', 'user.email', 't@example.com');
    git(work, 'config', 'user.name', 't');
    writeSkill(join(work, 'from-git'), 'from-git', 'From git');
    git(work, 'add', '.');
    git(work, 'commit', '-q', '-m', 'skill');
    const bare = join(root, 'from-git.git');
    const clone = Bun.spawnSync(['git', 'clone', '--bare', work, bare], { env, cwd: root });
    expect(clone.exitCode).toBe(0);

    const added = cli('skills', 'add', `file://${bare}`);
    expect(added.code).toBe(0);
    expect(added.out).toContain('Added skill "from-git"');

    const repo = join(root, 'repo');
    mkdirSync(join(repo, 'docs'), { recursive: true });
    git(root, 'init', '-q', '-b', 'main', repo);
    git(repo, 'config', 'user.email', 't@example.com');
    git(repo, 'config', 'user.name', 't');
    writeFileSync(join(repo, 'README.md'), '# app\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');
    expect(cli('init', repo).code).toBe(0);
    writeSkill(join(repo, '.akoso', 'skills', 'local-skill'), 'local-skill', 'Repo skill');

    const inProject = cli('skills', 'list', '-p', 'repo');
    expect(inProject.code).toBe(0);
    expect(inProject.out).toContain('from-git');
    expect(inProject.out).toContain('local-skill');
    expect(inProject.out).toContain('repo:repo');

    const json = cli('skills', 'list', '--json');
    const parsed = JSON.parse(json.out) as {
        name: string;
        source: string;
        project?: string;
    }[];
    expect(parsed.find((skill) => skill.name === 'local-skill')).toMatchObject({
        source: 'repo',
        project: 'repo',
    });
    expect(cli('skills', 'list', '-p', 'ghost').code).toBe(2);
    expect(cli('skills', 'nonsense').code).toBe(2);
});
