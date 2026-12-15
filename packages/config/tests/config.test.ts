import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Database, openDb } from '@alakoso/db';
import { runSync } from '@alakoso/shared';
import {
    CONFIG_FILE,
    configPath,
    deepMerge,
    detectCommands,
    detectIdRegex,
    detectPreview,
    detectTasks,
    findEnvFiles,
    getPath,
    initProject,
    listProjects,
    loadProject,
    parseCliValue,
    projectForPath,
    registerProject,
    setConfigKey,
    setPath,
    unregisterProject,
    updateAgents,
} from '../src';
import { makeRepo, sandbox } from './helpers';

let box: ReturnType<typeof sandbox>;
let db: Database;
beforeEach(() => {
    box = sandbox();
    db = openDb();
});
afterEach(() => {
    db.close();
    box.cleanup();
});

describe('merge helpers', () => {
    test('deepMerge merges objects, replaces arrays, never mutates inputs', () => {
        const base = { a: { b: 1, c: [1, 2] }, d: 'x' };
        const out = deepMerge(base, { a: { c: [9] }, e: true });
        expect(out).toEqual({ a: { b: 1, c: [9] }, d: 'x', e: true } as typeof out);
        expect(base.a.c).toEqual([1, 2]);
    });

    test('get/set dotted paths; refuses prototype keys', () => {
        const obj: Record<string, unknown> = {};
        setPath(obj, 'agents.builder.model', 'opus');
        expect(getPath(obj, 'agents.builder.model')).toBe('opus');
        expect(() => setPath(obj, '__proto__.polluted', 1)).toThrow();
        expect(parseCliValue('true')).toBe(true);
        expect(parseCliValue('3')).toBe(3);
        expect(parseCliValue('sonnet')).toBe('sonnet');
    });
});

describe('detection', () => {
    test('task file and id pattern', () => {
        const repo = makeRepo(box.root, 'r', { 'docs/PLAN.md': '# Plan\n\n- [ ] **M1.2 Build it** — do it\n' });
        expect(detectTasks(repo)).toMatchObject({ source: 'markdown', file: 'docs/PLAN.md', id_regex: 'M\\d+\\.\\d+' });
        expect(detectIdRegex(join(repo, 'docs/PLAN.md'))).toBe('M\\d+\\.\\d+');
        const bare = makeRepo(box.root, 'bare');
        expect(detectTasks(bare).source).toBe('native');
    });

    test('commands and preview for a pnpm monorepo', () => {
        const repo = makeRepo(box.root, 'web', {
            'package.json': JSON.stringify({ scripts: { lint: 'x', typecheck: 'x', test: 'x', e2e: 'x', dev: 'x' } }),
            'pnpm-lock.yaml': '',
            'apps/web/.env': 'PORT=3456\n',
            'apps/web/.env.example': 'PORT=1\n',
        });
        expect(detectCommands(repo)).toEqual({
            setup: ['pnpm install'],
            checks: ['pnpm lint', 'pnpm typecheck', 'pnpm test'],
            e2e: 'pnpm e2e',
            e2e_on: ['apps/web'],
            pre_merge: ['pnpm typecheck'],
        });
        expect(detectPreview(repo)).toMatchObject({ command: 'pnpm dev', port: 3456, url: 'http://localhost:3456' });
        expect(findEnvFiles(repo)).toEqual(['apps/web/.env']);
    });

    test('other stacks', () => {
        expect(detectCommands(makeRepo(box.root, 'go', { 'go.mod': 'module x\n' })).checks).toEqual(['go test ./...']);
        expect(detectCommands(makeRepo(box.root, 'py', { 'pyproject.toml': '' })).setup).toEqual(['uv sync']);
        expect(detectCommands(makeRepo(box.root, 'none')).checks).toEqual([]);
    });
});

describe('registry', () => {
    test('register, find by cwd, rename, unregister', () => {
        const repo = makeRepo(box.root, 'alpha');
        registerProject(db, repo);
        expect(listProjects(db).map((p) => p.name)).toEqual(['alpha']);
        mkdirSync(join(repo, 'src', 'deep'), { recursive: true });
        expect(projectForPath(db, join(repo, 'src', 'deep'))?.name).toBe('alpha');
        expect(projectForPath(db, box.root)).toBeNull();
        registerProject(db, repo, 'renamed');
        expect(listProjects(db).map((p) => p.name)).toEqual(['renamed']);
        expect(unregisterProject(db, 'renamed')).toBe(true);
        expect(listProjects(db)).toEqual([]);
    });

    test('refuses non-repos, bad names and a name taken by another path', () => {
        mkdirSync(join(box.root, 'plain'));
        expect(() => registerProject(db, join(box.root, 'plain'))).toThrow('not a git repository');
        const a = makeRepo(box.root, 'a');
        const b = makeRepo(box.root, 'b');
        expect(() => registerProject(db, a, 'bad name')).toThrow('invalid project name');
        registerProject(db, a, 'shared');
        expect(() => registerProject(db, b, 'shared')).toThrow('already registered');
    });

    test('renaming keeps the project issues', () => {
        const repo = makeRepo(box.root, 'keep');
        registerProject(db, repo);
        db.run("INSERT INTO issues (project, key, title, created_at, updated_at) VALUES ('keep','K1','t','x','x')");
        registerProject(db, repo, 'kept');
        expect(db.query("SELECT project FROM issues WHERE key='K1'").get()).toEqual({ project: 'kept' });
    });
});

describe('init and project config', () => {
    test('init writes config, env script, gitignore, hygiene and registers', () => {
        const repo = makeRepo(box.root, 'fresh', { 'docs/PLAN.md': '- [ ] **M1.1 First** — go\n' }, 'master');
        const result = initProject(db, repo);
        expect(result.created).toBe(true);
        expect(result.config.base_branch).toBe('master');
        expect(result.config.tasks.source).toBe('markdown');
        expect(existsSync(configPath(repo))).toBe(true);
        expect(existsSync(join(repo, '.alakoso/env.sh'))).toBe(true);
        expect(readFileSync(join(repo, '.gitignore'), 'utf8')).toContain('.alakoso/runs/');
        expect(existsSync(join(repo, '.gitattributes'))).toBe(true);
        expect(runSync(['git', '-C', repo, 'config', 'core.autocrlf']).stdout.trim()).toBe('false');
        expect(result.config.worktree_root).toBe(join(box.root, 'data', 'alakoso', 'worktrees', 'fresh'));
        // Running init again changes nothing.
        const again = initProject(db, repo);
        expect(again.created).toBe(false);
        expect(readFileSync(join(repo, '.gitignore'), 'utf8').match(/alakoso run artifacts/g)).toHaveLength(1);
    });

    test('init imports an aroom config and leaves aroom files alone', () => {
        const aroom = {
            project: 'aworin',
            base_branch: 'master',
            worktree_root: '/home/someone/.local/share/agent-room/worktrees/aworin',
            tasks: { adapter: 'markdown', file: 'docs/PLAN.md', id_regex: 'M\\d+\\.\\d+' },
            commands: { setup: ['pnpm install'], checks: ['pnpm lint', 'pnpm typecheck'] },
            isolation: { env_script: '.agent/env.sh', copy_env: ['apps/api/.env'] },
            agents: {
                builder: { runner: 'claude', model: 'opus', timeout_min: 60 },
                verifier: { runner: 'opencode', model: '' },
            },
            limits: { async: true, builders: 2, verifiers: 1 },
            push: { enabled: true, remote: 'origin', no_verify: true },
        };
        const repo = makeRepo(box.root, 'aworin-src', {
            '.agent/config.json': JSON.stringify(aroom),
            '.agent/env.sh': 'export X=1\n',
        });
        const result = initProject(db, repo);
        expect(result.importedFromAroom).toBe(true);
        const cfg = result.config;
        expect(cfg.project).toBe('aworin');
        expect(cfg.tasks.source).toBe('markdown');
        expect((cfg.tasks as Record<string, unknown>).adapter).toBeUndefined();
        expect(cfg.agents.builder).toEqual({ runner: 'claude', model: 'opus', timeout_min: 60 });
        expect(cfg.agents.verifier?.timeout_min).toBe(40);
        expect(cfg.limits).toMatchObject({ async: true, builders: 2, verifiers: 1, fix_rounds: 2 });
        expect(cfg.isolation.env_script).toBe('.agent/env.sh');
        expect(cfg.worktree_root).toBe(join(box.root, 'data', 'alakoso', 'worktrees', 'aworin'));
        expect(cfg.commands.pre_merge).toEqual(['pnpm typecheck']);
        expect(cfg.push.enabled).toBe(true);
        expect(JSON.parse(readFileSync(join(repo, '.agent/config.json'), 'utf8'))).toEqual(aroom);
        expect(listProjects(db).map((p) => p.name)).toEqual(['aworin']);
    });

    test('loadProject reads aroom config even before init', () => {
        const repo = makeRepo(box.root, 'legacy', {
            '.agent/config.json': JSON.stringify({ tasks: { adapter: 'github' } }),
        });
        expect(loadProject(repo).tasks.source).toBe('github');
    });

    test('ALAKOSO_MOCK switches every agent to the mock runner', () => {
        const repo = makeRepo(box.root, 'mocked');
        process.env.ALAKOSO_MOCK = '1';
        expect(Object.values(loadProject(repo).agents).every((a) => a.runner === 'mock')).toBe(true);
        delete process.env.ALAKOSO_MOCK;
    });

    test('setConfigKey keeps the rest of the file', () => {
        const repo = makeRepo(box.root, 'keys');
        initProject(db, repo);
        const before = JSON.parse(readFileSync(configPath(repo), 'utf8'));
        const cfg = setConfigKey(repo, 'agents.verifier.model', 'sonnet');
        expect(cfg.agents.verifier?.model).toBe('sonnet');
        const after = JSON.parse(readFileSync(configPath(repo), 'utf8'));
        expect({ ...after, agents: before.agents }).toEqual(before);
    });

    test('updateAgents validates and commits the config when it is the only change', () => {
        const repo = makeRepo(box.root, 'agents');
        initProject(db, repo);
        runSync(['git', '-C', repo, 'add', '-A']);
        runSync(['git', '-C', repo, 'commit', '-q', '-m', 'add config']);
        expect(() => updateAgents(repo, { builder: { runner: 'nope' } }, ['claude', 'mock'])).toThrow('unknown runner');
        expect(() => updateAgents(repo, { builder: { model: 'bad model!' } }, ['claude'])).toThrow('invalid model');
        const cfg = updateAgents(repo, { builder: { runner: 'mock', model: 'm-1' } }, ['claude', 'mock']);
        expect(cfg.agents.builder).toMatchObject({ runner: 'mock', model: 'm-1' });
        expect(runSync(['git', '-C', repo, 'status', '--porcelain']).stdout.trim()).toBe('');
        expect(runSync(['git', '-C', repo, 'log', '-1', '--format=%s']).stdout.trim()).toBe(
            'chore: update alakoso config'
        );
        // With other uncommitted work, the config is not committed.
        writeFileSync(join(repo, 'README.md'), 'changed\n');
        updateAgents(repo, { builder: { model: 'm-2' } }, ['mock']);
        expect(runSync(['git', '-C', repo, 'status', '--porcelain']).stdout).toContain(CONFIG_FILE);
    });
});
