import { afterAll, beforeAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let root: string;
let env: Record<string, string>;
const main = join(import.meta.dir, '..', 'src', 'main.ts');

beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-secrets-cli-'));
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
    const proc = spawnSync('bun', [main, ...args], { env, cwd: root, encoding: 'utf8' });
    return { code: proc.status, out: proc.stdout ?? '', err: proc.stderr ?? '' };
}

function cliWithInput(input: string, ...args: string[]) {
    const proc = spawnSync('bun', [main, ...args], {
        env,
        cwd: root,
        encoding: 'utf8',
        input,
    });
    return { code: proc.status, out: proc.stdout ?? '', err: proc.stderr ?? '' };
}

function makeProject(name: string): string {
    const repo = join(root, name);
    mkdirSync(join(repo, 'docs'), { recursive: true });
    Bun.spawnSync(['git', '-C', repo, 'init', '-q', '-b', 'main']);
    Bun.spawnSync(['git', '-C', repo, 'config', 'user.email', 't@e.com']);
    Bun.spawnSync(['git', '-C', repo, 'config', 'user.name', 't']);
    const proc = Bun.spawnSync(['bun', main, 'init', repo], { env });
    expect(proc.exitCode).toBe(0);
    return repo;
}

test('secret CLI sets from stdin only, lists metadata, updates, removes and never prints values', () => {
    makeProject('demo');
    const secret = 'cli-super-secret-value';
    const set = cliWithInput(`${secret}\n`, 'secret', 'set', 'API_KEY', '-p', 'demo');
    expect(set.code).toBe(0);
    expect(set.out).toContain('Stored secret API_KEY in demo');
    expect(set.out).not.toContain(secret);
    expect(set.err).not.toContain(secret);

    const keyPath =
        process.platform === 'win32'
            ? join(root, 'local', 'akoso', 'secret.key')
            : join(root, 'config', 'akoso', 'secret.key');
    expect(existsSync(keyPath)).toBe(true);
    if (process.platform !== 'win32') expect(statSync(keyPath).mode & 0o777).toBe(0o600);

    const listJson = cli('secret', 'list', '-p', 'demo', '--json');
    expect(listJson.code).toBe(0);
    const parsed = JSON.parse(listJson.out) as { name: string; project: string }[];
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ name: 'API_KEY', project: 'demo' });
    expect(listJson.out).not.toContain(secret);
    expect(listJson.out).not.toContain('ciphertext');
    expect(listJson.out).not.toContain('iv');

    const listed = cli('secret', 'list', '-p', 'demo');
    expect(listed.code).toBe(0);
    expect(listed.out).toContain('API_KEY');
    expect(listed.out).not.toContain(secret);

    const updatedValue = 'cli-updated-secret-value';
    const setJson = cliWithInput(updatedValue, 'secret', 'set', 'API_KEY', '-p', 'demo', '--json');
    expect(setJson.code).toBe(0);
    const saved = JSON.parse(setJson.out) as { name: string; createdAt: string; updatedAt: string };
    expect(saved.name).toBe('API_KEY');
    expect(saved).not.toHaveProperty('value');
    expect(setJson.out).not.toContain(updatedValue);
    const humanUpdate = cliWithInput('third-secret-value\n', 'secret', 'set', 'API_KEY', '-p', 'demo');
    expect(humanUpdate.code).toBe(0);
    expect(humanUpdate.out).toContain('Updated secret API_KEY in demo');
    expect(cli('secret', 'list', '-p', 'demo', '--json').out).toContain('API_KEY');
    expect((JSON.parse(cli('secret', 'list', '-p', 'demo', '--json').out) as unknown[]).length).toBe(1);

    // The value is never accepted as argv, and an empty stdin is rejected.
    const argvValue = cliWithInput('ignored-stdin', 'secret', 'set', 'API_KEY', 'leaked-on-argv', '-p', 'demo');
    expect(argvValue.code).toBe(2);
    expect(argvValue.err).toContain('stdin');
    expect(argvValue.err).not.toContain('leaked-on-argv');
    expect(argvValue.out).not.toContain('ignored-stdin');

    const empty = cliWithInput('', 'secret', 'set', 'EMPTY_KEY', '-p', 'demo');
    expect(empty.code).not.toBe(0);
    expect(empty.err).toContain('empty');

    const badName = cliWithInput('some-value', 'secret', 'set', 'bad-name', '-p', 'demo');
    expect(badName.code).not.toBe(0);
    expect(badName.err).toContain('must start with an uppercase letter');
    expect(badName.err).not.toContain('some-value');

    const removed = cli('secret', 'remove', 'API_KEY', '-p', 'demo', '--json');
    expect(removed.code).toBe(0);
    expect(JSON.parse(removed.out)).toEqual({ removed: true, name: 'API_KEY', project: 'demo' });
    expect(cli('secret', 'list', '-p', 'demo').out).toContain('No secrets for demo.');
    const missing = cli('secret', 'remove', 'API_KEY', '-p', 'demo');
    expect(missing.code).toBe(1);
    expect(missing.err).toContain('no secret API_KEY in demo');
    expect(cli('secret', '--help').code).toBe(0);
});
