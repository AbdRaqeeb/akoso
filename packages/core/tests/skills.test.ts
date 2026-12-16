import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { RunRequest } from '@akoso/adapter-sdk';
import { initProject, loadProject } from '@akoso/config';
import { type Database, openDb } from '@akoso/db';
import mockRunner from '@akoso/runner-mock';
import { appError, configDir, runSync, skillsDir } from '@akoso/shared';
import {
    addSkill,
    assertSkillName,
    listSkills,
    newRegistry,
    parseSkillText,
    removeSkill,
    resolveSkill,
    runTask,
    syncSkillsForAgent,
    withAgentSkills,
} from '../src';

let root: string;
let saved: NodeJS.ProcessEnv;

function sh(cwd: string, ...args: string[]) {
    const result = runSync(['git', '-C', cwd, ...args]);
    if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
}

function makeGitRepo(name: string): string {
    const repo = join(root, name);
    mkdirSync(repo, { recursive: true });
    sh(root, 'init', '-q', '-b', 'main', repo);
    sh(repo, 'config', 'user.email', 't@example.com');
    sh(repo, 'config', 'user.name', 't');
    writeFileSync(join(repo, 'README.md'), '# app\n');
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-q', '-m', 'init');
    return repo;
}

function writeSkill(dir: string, name: string, description: string, files: Record<string, string> = {}): void {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
        join(dir, 'SKILL.md'),
        ['---', `name: ${name}`, `description: ${description}`, '---', '', `# ${name}`, '', 'Instructions.'].join('\n')
    );
    for (const [rel, text] of Object.entries(files)) {
        const path = join(dir, rel);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text);
    }
}

function expectAppError(fn: () => unknown, code: string, message?: RegExp): void {
    try {
        fn();
        throw new Error('expected an error');
    } catch (error) {
        expect((error as { code?: string }).code).toBe(code);
        if (message) expect(String((error as Error).message)).toMatch(message);
    }
}

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-skills-'));
    saved = { ...process.env };
    process.env.XDG_CONFIG_HOME = join(root, 'config');
    process.env.XDG_DATA_HOME = join(root, 'data');
    process.env.LOCALAPPDATA = join(root, 'local');
    delete process.env.AKOSO_MOCK;
    delete process.env.AKOSO_MOCK_FAIL_FIRST;
});

afterEach(() => {
    process.env = saved;
    rmSync(root, { recursive: true, force: true });
});

describe('SKILL.md parsing', () => {
    test('reads name, description, extra keys and body', () => {
        const parsed = parseSkillText(
            [
                '---',
                'name: "code-review"',
                "description: 'Review changes carefully'",
                'license: MIT',
                '---',
                '',
                'Follow the checklist.',
            ].join('\n')
        );
        expect(parsed).toMatchObject({
            name: 'code-review',
            description: 'Review changes carefully',
            body: 'Follow the checklist.',
            frontmatter: { name: 'code-review', description: 'Review changes carefully', license: 'MIT' },
        });
    });

    test('uses the folder fallback without frontmatter, and rejects bad names or unclosed frontmatter', () => {
        expect(parseSkillText('# Plain skill\n\nDo it.', 'plain')).toMatchObject({
            name: 'plain',
            description: '',
            body: '# Plain skill\n\nDo it.',
        });
        expect(() => parseSkillText('no frontmatter')).toThrow(/missing frontmatter/);
        expect(() => parseSkillText('---\nname: ok\n')).toThrow(/not closed/);
        expect(() => parseSkillText('---\nname: ../escape\n---\n')).toThrow(/invalid skill name/);
        expect(() => parseSkillText('---\nbroken line\n---\n')).toThrow(/expected "key: value"/);
        expect(() => assertSkillName('a/b')).toThrow(/invalid skill name/);
        expect(assertSkillName('fine.name-1')).toBe('fine.name-1');
    });
});

describe('shared and repo discovery', () => {
    test('lists both sources, repo overrides shared on resolve, and skips broken folders', () => {
        const shared = skillsDir();
        writeSkill(join(shared, 'shared-one'), 'shared-one', 'Shared one');
        writeSkill(join(shared, 'overlap'), 'overlap', 'Shared overlap');
        mkdirSync(join(shared, 'broken'), { recursive: true });
        writeFileSync(join(shared, 'broken', 'SKILL.md'), '---\nname: [bad\n---\n');
        mkdirSync(join(shared, 'empty'), { recursive: true });

        const repo = makeGitRepo('app');
        const repoSKills = join(repo, '.akoso', 'skills');
        writeSkill(join(repoSKills, 'overlap'), 'overlap', 'Repo overlap');
        writeSkill(join(repoSKills, 'local'), 'local', 'Repo local');

        const listed = listSkills({ projects: [{ name: 'app', path: repo }] });
        const sharedOne = listed.find((skill) => skill.name === 'shared-one');
        expect(sharedOne).toMatchObject({ source: 'shared', description: 'Shared one' });
        const sharedOverlap = listed.find((skill) => skill.name === 'overlap' && skill.source === 'shared');
        expect(sharedOverlap?.overriddenBy).toEqual(['app']);
        const repoOverlap = listed.find((skill) => skill.name === 'overlap' && skill.source === 'repo');
        expect(repoOverlap).toMatchObject({ source: 'repo', project: 'app', description: 'Repo overlap' });
        expect(listed.some((skill) => skill.name === 'broken' || skill.name === 'empty')).toBe(false);

        expect(resolveSkill('overlap', repo)).toMatchObject({ source: 'repo', description: 'Repo overlap' });
        expect(resolveSkill('shared-one', repo)).toMatchObject({ source: 'shared' });
        expect(resolveSkill('local', repo)).toMatchObject({ source: 'repo' });
        expect(resolveSkill('missing', repo)).toBeUndefined();
        expectAppError(() => resolveSkill('../x', repo), 'skills/invalid');
    });
});

describe('add and remove', () => {
    test('copies a skill folder (including references) into the shared library, handles --force and --name', () => {
        const source = join(root, 'source-skill');
        writeSkill(source, 'review', 'Reviews code', {
            'references/checklist.md': 'Check tests.',
            'scripts/run.sh': 'echo ok\n',
        });
        const added = addSkill({ source });
        expect(added.name).toBe('review');
        expect(added.path).toBe(join(skillsDir(), 'review'));
        expect(readFileSync(join(added.path, 'references', 'checklist.md'), 'utf8')).toBe('Check tests.');
        expect(existsSync(join(added.path, 'scripts', 'run.sh'))).toBe(true);

        expectAppError(() => addSkill({ source }), 'skills/exists', /already exists/);
        writeSkill(source, 'review', 'Reviews code v2');
        const replaced = addSkill({ source, force: true });
        expect(replaced.description).toBe('Reviews code v2');

        const viaFile = addSkill({ source: join(source, 'SKILL.md'), name: 'renamed' });
        expect(viaFile.name).toBe('renamed');
        expect(viaFile.path).toBe(join(skillsDir(), 'renamed'));
        expect(readFileSync(join(viaFile.path, 'SKILL.md'), 'utf8')).toContain('name: renamed');

        const removed = removeSkill('renamed');
        expect(removed.name).toBe('renamed');
        expect(existsSync(join(skillsDir(), 'renamed'))).toBe(false);
        expectAppError(() => removeSkill('renamed'), 'skills/not-found');
        expectAppError(() => removeSkill('../etc'), 'skills/invalid');
        expectAppError(() => addSkill({ source: join(root, 'missing') }), 'skills/not-found');
        const noSkill = join(root, 'not-a-skill');
        mkdirSync(noSkill, { recursive: true });
        expectAppError(() => addSkill({ source: noSkill }), 'skills/invalid', /no SKILL.md/);
        expectAppError(() => addSkill({ source: join(noSkill, 'README.md') }), 'skills/not-found');
    });

    test('clones a git URL (local file:// bare fixture), drops .git, and reports clone failures', () => {
        const work = makeGitRepo('git-work');
        writeSkill(join(work, 'git-skill'), 'git-skill', 'From git');
        sh(work, 'add', '.');
        sh(work, 'commit', '-q', '-m', 'add skill');
        const bare = join(root, 'git-skill.git');
        const cloned = runSync(['git', 'clone', '--bare', work, bare]);
        expect(cloned.code).toBe(0);

        const added = addSkill({ source: `file://${bare}` });
        expect(added.name).toBe('git-skill');
        expect(readFileSync(join(added.path, 'SKILL.md'), 'utf8')).toContain('From git');
        expect(existsSync(join(added.path, '.git'))).toBe(false);

        expectAppError(() => addSkill({ source: `file://${join(root, 'no-such.git')}` }), 'skills/git', /clone/);
    });
});

describe('syncing skills for a run', () => {
    test('copies into the runner skillsDir, refills repo overrides, restores existing targets and cleans up', async () => {
        const shared = skillsDir();
        writeSkill(join(shared, 'shared-skill'), 'shared-skill', 'Shared');
        writeSkill(join(shared, 'overlap'), 'overlap', 'Shared version');
        const repo = makeGitRepo('app');
        writeSkill(join(repo, '.akoso', 'skills', 'overlap'), 'overlap', 'Repo version');
        const cwd = makeGitRepo('worktree');
        const runner = { id: 'fake', skillsDir: '.claude/skills' };

        // Nothing pre-existing: everything is removed afterwards.
        const handle = syncSkillsForAgent({
            cwd,
            agent: { name: 'builder', skills: ['shared-skill', 'overlap'] },
            projectPath: repo,
            runner,
        });
        expect(handle).not.toBeNull();
        expect(handle?.skills).toEqual(['shared-skill', 'overlap']);
        expect(readFileSync(join(cwd, '.claude', 'skills', 'shared-skill', 'SKILL.md'), 'utf8')).toContain('Shared');
        expect(readFileSync(join(cwd, '.claude', 'skills', 'overlap', 'SKILL.md'), 'utf8')).toContain('Repo version');
        // Git doesn't see the temporary files as untracked while they exist.
        expect(sh(cwd, 'status', '--porcelain')).toBe('');
        handle?.restore();
        expect(existsSync(join(cwd, '.claude'))).toBe(false);
        expect(sh(cwd, 'status', '--porcelain')).toBe('');

        // Pre-existing target and unrelated sibling are restored/kept.
        const existing = join(cwd, '.claude', 'skills', 'shared-skill');
        mkdirSync(existing, { recursive: true });
        writeFileSync(join(existing, 'old.txt'), 'keep me');
        const sibling = join(cwd, '.claude', 'skills', 'mine');
        writeSkill(sibling, 'mine', 'Mine');
        const second = syncSkillsForAgent({
            cwd,
            agent: { name: 'builder', skills: ['shared-skill'] },
            projectPath: repo,
            runner,
        });
        expect(existsSync(join(existing, 'SKILL.md'))).toBe(true);
        expect(existsSync(join(existing, 'old.txt'))).toBe(false);
        second?.restore();
        expect(readFileSync(join(existing, 'old.txt'), 'utf8')).toBe('keep me');
        expect(existsSync(join(existing, 'SKILL.md'))).toBe(false);
        expect(existsSync(join(sibling, 'SKILL.md'))).toBe(true);

        // withAgentSkills restores even when the callback throws.
        await expect(
            withAgentSkills(
                { cwd, agent: { name: 'builder', skills: ['shared-skill'] }, projectPath: repo, runner },
                async () => {
                    expect(existsSync(join(existing, 'SKILL.md'))).toBe(true);
                    throw appError('test/fail', 'boom');
                }
            )
        ).rejects.toThrow('boom');
        expect(readFileSync(join(existing, 'old.txt'), 'utf8')).toBe('keep me');
    });

    test('skips runners without skillsDir, rejects unsafe dirs, and reports missing skills clearly', () => {
        const repo = makeGitRepo('app');
        const cwd = makeGitRepo('worktree');
        expect(
            syncSkillsForAgent({
                cwd,
                agent: { name: 'builder', skills: [] },
                projectPath: repo,
                runner: { id: 'none', skillsDir: '.claude/skills' },
            })
        ).toBeNull();
        expect(
            syncSkillsForAgent({
                cwd,
                agent: { name: 'builder', skills: ['x'] },
                projectPath: repo,
                runner: { id: 'none' },
            })
        ).toBeNull();
        expectAppError(
            () =>
                syncSkillsForAgent({
                    cwd,
                    agent: { name: 'builder', skills: ['x'] },
                    projectPath: repo,
                    runner: { id: 'bad', skillsDir: '../outside' },
                }),
            'skills/invalid',
            /skillsDir/
        );
        writeSkill(join(skillsDir(), 'known'), 'known', 'Known');
        expectAppError(
            () =>
                syncSkillsForAgent({
                    cwd,
                    agent: { name: 'builder', skills: ['ghost'] },
                    projectPath: repo,
                    runner: { id: 'ok', skillsDir: '.claude/skills' },
                }),
            'skills/not-found',
            /ghost/
        );
        const known = syncSkillsForAgent({
            cwd,
            agent: { name: 'builder', skills: ['known'] },
            projectPath: repo,
            runner: { id: 'ok', skillsDir: '.claude/skills' },
        });
        expect(known?.skills).toEqual(['known']);
        known?.restore();
    });
});

describe('pipeline and adapter wiring', () => {
    test('syncs an agent file skills[] into the worktree during builder and verifier runs, then cleans up', async () => {
        const db: Database = openDb(join(root, 'a.db'));
        try {
            const repo = makeGitRepo('app');
            initProject(db, repo, 'app');
            sh(repo, 'add', '-A');
            sh(repo, 'commit', '-q', '-m', 'akoso config');
            // Named builder and verifier with skills from the shared library.
            const writeAgent = (name: string, role: string, skills: string[]) => {
                writeFileSync(
                    join(repo, '.akoso', 'agents', `${name}.md`),
                    [
                        '---',
                        `role: ${role}`,
                        'runner: mock',
                        'model:',
                        `skills: [${skills.join(', ')}]`,
                        'timeout_min: 5',
                        '---',
                        '',
                        `${name} instructions`,
                    ].join('\n')
                );
            };
            writeAgent('builder', 'builder', ['builder-skill']);
            writeAgent('verifier', 'verifier', ['verify-skill']);
            sh(repo, 'add', '-A');
            sh(repo, 'commit', '-q', '-m', 'agents');
            writeSkill(join(skillsDir(), 'builder-skill'), 'builder-skill', 'Builder skill');
            writeSkill(join(skillsDir(), 'verify-skill'), 'verify-skill', 'Verifier skill');

            const seen: {
                role: string;
                cwd: string;
                builderSkill: boolean;
                verifySkill: boolean;
                status: string;
            }[] = [];
            const spy = {
                ...mockRunner,
                start(req: RunRequest) {
                    seen.push({
                        role: req.role,
                        cwd: req.cwd,
                        builderSkill: existsSync(join(req.cwd, '.claude', 'skills', 'builder-skill', 'SKILL.md')),
                        verifySkill: existsSync(join(req.cwd, '.claude', 'skills', 'verify-skill', 'SKILL.md')),
                        status: sh(req.cwd, 'status', '--porcelain'),
                    });
                    return mockRunner.start(req);
                },
            } as typeof mockRunner;
            const registry = newRegistry();
            registry.registerRunner(spy);
            const project = loadProject(repo);
            project.commands.checks = [];
            project.commands.setup = [];
            project.limits.auto_merge = false;
            project.limits.fix_rounds = 0;
            // Create a task issue directly through the service.
            const { newIssueServiceFromDb } = await import('../src');
            const issues = newIssueServiceFromDb({ DB: db });
            const created = issues.create({ project: 'app', title: 'Do work', status: 'todo' });
            const run = await runTask({ db, registry, project, runsRoot: join(root, 'runs') }, created.key);
            expect(run.state).toBe('passed');
            const builderSeen = seen.find((entry) => entry.role === 'builder');
            expect(builderSeen).toMatchObject({ builderSkill: true, verifySkill: false, status: '' });
            const verifierSeen = seen.find((entry) => entry.role === 'verifier');
            expect(verifierSeen).toMatchObject({ verifySkill: true, builderSkill: false, status: '' });
            const worktree = run.worktree as string;
            expect(existsSync(join(worktree, '.claude', 'skills'))).toBe(false);
            expect(sh(worktree, 'status', '--porcelain')).toBe('');
            expect(sh(worktree, 'show', '--name-only', '--format=', 'HEAD')).not.toContain('.claude');
        } finally {
            db.close(true);
        }
    });

    test('missing agent skill fails the task run with a clear error', async () => {
        const db = openDb(join(root, 'b.db'));
        try {
            const repo = makeGitRepo('app');
            initProject(db, repo, 'app');
            writeFileSync(
                join(repo, '.akoso', 'agents', 'builder.md'),
                [
                    '---',
                    'role: builder',
                    'runner: mock',
                    'model:',
                    'skills: [ghost-skill]',
                    'timeout_min: 5',
                    '---',
                    '',
                ].join('\n')
            );
            sh(repo, 'add', '-A');
            sh(repo, 'commit', '-q', '-m', 'agent');
            const registry = newRegistry();
            registry.registerRunner(mockRunner);
            const { newIssueServiceFromDb } = await import('../src');
            const created = newIssueServiceFromDb({ DB: db }).create({
                project: 'app',
                title: 'Needs a missing skill',
                status: 'todo',
            });
            const project = loadProject(repo);
            project.commands.checks = [];
            project.commands.setup = [];
            const run = await runTask({ db, registry, project, runsRoot: join(root, 'runs') }, created.key);
            expect(run.state).toBe('failed');
            expect(String(run.data.error)).toContain('ghost-skill');
            expect(String(run.data.error)).toContain('not found');
        } finally {
            db.close(true);
        }
    });
});

test('configDir and skillsDir follow XDG_CONFIG_HOME', () => {
    expect(skillsDir()).toBe(join(configDir(), 'skills'));
    expect(skillsDir()).toBe(join(root, 'config', 'akoso', 'skills'));
});
