import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerProject } from '@akoso/config';
import type { Skill } from '@akoso/core';
import { runSync } from '@akoso/shared';
import { newTestServer, TEST_ADMIN } from '../utils/server';

let server: Awaited<ReturnType<typeof newTestServer>>;
let savedEnv: NodeJS.ProcessEnv;

function sh(cwd: string, ...args: string[]) {
    const result = runSync(['git', '-C', cwd, ...args]);
    if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
}

function writeSkill(dir: string, name: string, description: string): void {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
        join(dir, 'SKILL.md'),
        ['---', `name: ${name}`, `description: ${description}`, '---', '', `# ${name}`].join('\n')
    );
}

function addRepo(name: string, agentSkills: string[]): string {
    const repo = join(server.dir, 'repos', name);
    mkdirSync(join(repo, '.akoso', 'agents'), { recursive: true });
    sh(server.dir, 'init', '-q', '-b', 'main', repo);
    sh(repo, 'config', 'user.email', 'test@example.com');
    sh(repo, 'config', 'user.name', 'Test');
    writeFileSync(join(repo, 'README.md'), '# app\n');
    writeFileSync(
        join(repo, '.akoso', 'config.json'),
        `${JSON.stringify(
            {
                project: name,
                base_branch: 'main',
                tasks: { source: 'native', file: '' },
                agents: { builder: { runner: 'mock', model: '', timeout_min: 60 } },
                commands: { setup: [], checks: [], pre_merge: [], check_timeout_min: 1 },
                limits: { fix_rounds: 0, auto_merge: false, requeue_attempts: 0 },
                isolation: { env_script: '' },
                push: { enabled: false, remote: 'origin', branch: '', no_verify: true },
            },
            null,
            4
        )}\n`
    );
    writeFileSync(
        join(repo, '.akoso', 'agents', 'builder.md'),
        [
            '---',
            'role: builder',
            'runner: mock',
            'model:',
            `skills: [${agentSkills.join(', ')}]`,
            'timeout_min: 15',
            '---',
            '',
            'Builder.',
        ].join('\n')
    );
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-q', '-m', 'init');
    registerProject(server.db, repo, name);
    return repo;
}

beforeEach(async () => {
    savedEnv = { ...process.env };
    server = await newTestServer();
    process.env.XDG_CONFIG_HOME = join(server.dir, 'config');
});

afterEach(() => {
    process.env = savedEnv;
    server.close();
    rmSync(server.dir, { recursive: true, force: true });
});

describe('skills API', () => {
    test('lists shared skills and repo skills, marks repo overrides, and includes referencing agents', async () => {
        const shared = join(server.dir, 'config', 'akoso', 'skills');
        writeSkill(join(shared, 'shared-one'), 'shared-one', 'Shared one');
        writeSkill(join(shared, 'overlap'), 'overlap', 'Shared overlap');
        const repo = addRepo('app', ['shared-one', 'overlap', 'local']);
        writeSkill(join(repo, '.akoso', 'skills', 'overlap'), 'overlap', 'Repo overlap');
        writeSkill(join(repo, '.akoso', 'skills', 'local'), 'local', 'Local skill');

        const response = await server.call('GET', '/api/skills');
        expect(response.status).toBe(200);
        const data = response.body.data as { shared: Skill[]; repo: Skill[] };
        const sharedOne = data.shared.find((skill) => skill.name === 'shared-one');
        expect(sharedOne).toMatchObject({ source: 'shared', description: 'Shared one', usedBy: ['app/builder'] });
        const sharedOverlap = data.shared.find((skill) => skill.name === 'overlap');
        expect(sharedOverlap?.overriddenBy).toEqual(['app']);
        expect(sharedOverlap?.usedBy).toEqual([]);
        const repoOverlap = data.repo.find((skill) => skill.name === 'overlap');
        expect(repoOverlap).toMatchObject({
            source: 'repo',
            project: 'app',
            description: 'Repo overlap',
            usedBy: ['app/builder'],
        });
        expect(data.repo.find((skill) => skill.name === 'local')).toMatchObject({
            source: 'repo',
            project: 'app',
            usedBy: ['app/builder'],
        });

        const scoped = await server.call('GET', '/api/skills?project=app');
        expect(scoped.status).toBe(200);
        expect((scoped.body.data as { repo: Skill[] }).repo).toHaveLength(2);
        expect((await server.call('GET', '/api/skills?project=ghost')).status).toBe(404);
    });

    test('requires project view for repo skills and hides projects the user cannot see', async () => {
        const shared = join(server.dir, 'config', 'akoso', 'skills');
        writeSkill(join(shared, 'shared-one'), 'shared-one', 'Shared one');
        const app = addRepo('app', ['shared-one']);
        writeSkill(join(app, '.akoso', 'skills', 'app-only'), 'app-only', 'App only');
        const beta = addRepo('beta', ['shared-one']);
        writeSkill(join(beta, '.akoso', 'skills', 'beta-only'), 'beta-only', 'Beta only');

        const viewer = await server.createUser({
            name: 'Vera',
            email: 'vera-skills@example.com',
            project: { name: 'app', role: 'viewer' },
        });
        const outsider = await server.createUser({ name: 'Otto', email: 'otto-skills@example.com' });
        const call = (cookie: string, path: string) => server.call('GET', path, undefined, { headers: { cookie } });

        expect((await call(viewer.cookie, '/api/skills?project=app')).status).toBe(200);
        expect((await call(viewer.cookie, '/api/skills?project=beta')).status).toBe(404);
        expect((await call(outsider.cookie, '/api/skills?project=app')).status).toBe(404);

        const all = await call(viewer.cookie, '/api/skills');
        expect(all.status).toBe(200);
        const data = all.body.data as { shared: Skill[]; repo: Skill[] };
        expect(data.shared.map((skill) => skill.name)).toContain('shared-one');
        expect(data.repo.map((skill) => skill.name)).toEqual(['app-only']);
        expect((all.body.data as { repo: Skill[] }).repo[0]).toMatchObject({ project: 'app' });

        const adminCookie = await server.login(TEST_ADMIN.email, TEST_ADMIN.password);
        const adminAll = await call(adminCookie, '/api/skills');
        expect((adminAll.body.data as { repo: Skill[] }).repo.map((skill) => skill.name).sort()).toEqual([
            'app-only',
            'beta-only',
        ]);
        const adminProject = await call(adminCookie, '/api/skills?project=beta');
        expect((adminProject.body.data as { repo: Skill[] }).repo.map((skill) => skill.name)).toEqual(['beta-only']);
    });
});
