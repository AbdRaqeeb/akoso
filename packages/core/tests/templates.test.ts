import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { initProject, loadProject, setConfigKey } from '@akoso/config';
import { type Database, openDb } from '@akoso/db';
import { isAppError, runSync } from '@akoso/shared';
import {
    exportProjectTemplate,
    importProjectTemplate,
    listTemplateLibrary,
    newAgentRepository,
    newBudgetServiceFromDb,
    newConfigHistoryService,
    newRoutineRepository,
    newRoutineServiceFromDb,
    newSecretRepository,
    newSecretService,
    type ProjectTemplate,
    parseProjectTemplate,
    readTemplateFromLibrary,
    saveTemplateToLibrary,
} from '../src';

let root: string;
let saved: NodeJS.ProcessEnv;
let db: Database;
let appRepo: string;
let betaRepo: string;

function sh(cwd: string, ...args: string[]) {
    const result = runSync(['git', '-C', cwd, ...args]);
    if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
}

function makeRepo(name: string): string {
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
        ['---', `name: ${name}`, `description: ${description}`, '---', '', `# ${name}`].join('\n')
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
        expect(isAppError(error)).toBe(true);
        expect((error as { code?: string }).code).toBe(code);
        if (message) expect(String((error as Error).message)).toMatch(message);
    }
}

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-templates-'));
    saved = { ...process.env };
    process.env.XDG_CONFIG_HOME = join(root, 'config');
    process.env.XDG_DATA_HOME = join(root, 'data');
    process.env.LOCALAPPDATA = join(root, 'local');
    db = openDb(join(root, 'test.db'));
    appRepo = makeRepo('app');
    betaRepo = makeRepo('beta');
    initProject(db, appRepo, 'app');
    initProject(db, betaRepo, 'beta');
});

afterEach(() => {
    db.close(true);
    process.env = saved;
    rmSync(root, { recursive: true, force: true });
});

describe('project template export/import', () => {
    test('roundtrips agents, skills, routines, policy and budgets and never leaks secrets', async () => {
        // Custom agent with all frontmatter fields and a shared skill plus a repo skill.
        writeFileSync(
            join(appRepo, '.akoso', 'agents', 'reviewer.md'),
            [
                '---',
                'role: verifier',
                'runner: mock',
                'model: model-x',
                'skills: [shared-skill, repo-skill]',
                'manager: lead',
                'timeout_min: 22',
                'heartbeat: 15',
                'wake_on: [assigned, approved]',
                'mcp:',
                '  github:',
                '    command: npx',
                '    args: ["-y", "server-github"]',
                '    env:',
                `      GITHUB_TOKEN: \${secret:GITHUB_TOKEN}`,
                '---',
                '',
                'Review carefully.',
            ].join('\n')
        );
        writeSkill(join(appRepo, '.akoso', 'skills', 'repo-skill'), 'repo-skill', 'Repo skill', {
            'references/checklist.md': 'Check tests.',
        });
        // Binary files are skipped by export.
        writeFileSync(join(appRepo, '.akoso', 'skills', 'repo-skill', 'image.bin'), Buffer.from([0, 1, 2, 3]));
        const sharedRoot = join(root, 'config', 'akoso', 'skills');
        writeSkill(join(sharedRoot, 'shared-skill'), 'shared-skill', 'Shared skill');
        writeSkill(join(sharedRoot, 'unrelated-shared'), 'unrelated-shared', 'Not referenced');
        writeSkill(
            join(appRepo, '.akoso', 'skills', 'unrelated-repo'),
            'unrelated-repo',
            'Not referenced? Actually repo'
        );

        setConfigKey(appRepo, 'policy', { security: ['reviewer', 'verifier'], docs: [] });

        const routines = newRoutineServiceFromDb({ DB: db });
        const sourceRoutine = routines.create({
            project: 'app',
            name: 'daily',
            cron: '0 9 * * *',
            issueTemplate: {
                title: 'Daily report {{date}}',
                body: 'Check status',
                labels: ['ops'],
                acceptance: ['Summarize'],
                priority: 1,
            },
            assignee: 'reviewer',
            enabled: false,
        });

        const budgets = newBudgetServiceFromDb({ DB: db });
        budgets.set({ scope: 'project', target: 'app', monthlyCapUsd: 25 });
        budgets.set({ scope: 'agent', target: 'reviewer', monthlyCapUsd: 5, enabled: false });
        budgets.set({ scope: 'agent', target: 'unrelated-agent', monthlyCapUsd: 99 });
        budgets.set({ scope: 'portfolio', target: 'default', monthlyCapUsd: 100 });

        const secretValue = 'TEMPLATE_SECRET_VALUE_12345';
        const secrets = newSecretService({
            secrets: newSecretRepository({ DB: db }),
            keyPath: join(root, 'config', 'akoso', 'secret.key'),
        });
        await secrets.set({ project: 'app', name: 'API_TOKEN', value: secretValue });
        const stored = db.query('SELECT ciphertext, iv FROM secrets WHERE project = ?').get('app') as {
            ciphertext: string;
            iv: string;
        };

        const template = exportProjectTemplate({ db, project: { name: 'app', path: appRepo } });
        const raw = JSON.stringify(template);

        expect(template.version).toBe(1);
        expect(template.project).toBe('app');
        expect(template.agents.find((agent) => agent.name === 'reviewer')).toEqual({
            name: 'reviewer',
            role: 'verifier',
            runner: 'mock',
            model: 'model-x',
            skills: ['shared-skill', 'repo-skill'],
            manager: 'lead',
            timeout_min: 22,
            heartbeat: 15,
            wake_on: ['assigned', 'approved'],
            mcp: {
                github: {
                    command: 'npx',
                    args: ['-y', 'server-github'],
                    env: { GITHUB_TOKEN: `\${secret:GITHUB_TOKEN}` },
                },
            },
            instructions: 'Review carefully.',
        });
        expect(template.agents.map((agent) => agent.name)).toContain('builder');

        const skillNames = template.skills.map((skill) => skill.name);
        expect(skillNames).toContain('repo-skill');
        expect(skillNames).toContain('shared-skill');
        expect(skillNames).toContain('unrelated-repo');
        expect(skillNames).not.toContain('unrelated-shared');
        const repoSkill = template.skills.find((skill) => skill.name === 'repo-skill');
        expect(repoSkill?.files['SKILL.md']).toContain('name: repo-skill');
        expect(repoSkill?.files['references/checklist.md']).toBe('Check tests.');
        expect(repoSkill?.files['image.bin']).toBeUndefined();
        expect(template.skills.find((skill) => skill.name === 'shared-skill')?.files['SKILL.md']).toContain(
            'Shared skill'
        );

        expect(template.routines).toEqual([
            {
                name: 'daily',
                cron: '0 9 * * *',
                issueTemplate: {
                    title: 'Daily report {{date}}',
                    body: 'Check status',
                    acceptance: ['Summarize'],
                    labels: ['ops'],
                    priority: 1,
                },
                assignee: 'reviewer',
                enabled: false,
            },
        ]);
        expect(template.policy).toEqual({ security: ['reviewer', 'verifier'], docs: [] });
        expect(template.budgets).toEqual([
            { scope: 'agent', target: 'reviewer', monthlyCapUsd: 5, enabled: false },
            { scope: 'project', target: 'app', monthlyCapUsd: 25, enabled: true },
        ]);

        // Never secrets: stored value, ciphertext/iv, routine webhook secret, config auth settings.
        expect(raw).not.toContain(secretValue);
        expect(raw).not.toContain(stored.ciphertext);
        expect(raw).not.toContain(stored.iv);
        expect(raw).not.toContain(sourceRoutine.webhookSecret);
        expect(raw).not.toContain('webhookSecret');
        expect(raw).not.toContain(secrets.list('app')[0]?.name ?? 'API_TOKEN');

        // Import into beta with history.
        const history = newConfigHistoryService({ db });
        const result = importProjectTemplate({
            db,
            project: { name: 'beta', path: betaRepo },
            template,
            history,
            actor: 'ada',
            action: 'import template',
        });
        expect(result.project).toBe('beta');
        expect(result.agents).toContain('reviewer');
        expect(result.skills).toEqual(skillNames);
        expect(result.routines).toEqual({ created: ['daily'], updated: [] });
        expect(result.budgets.find((budget) => budget.scope === 'project')).toMatchObject({
            target: 'beta',
            monthlyCapUsd: 25,
        });
        expect(result.budgets.find((budget) => budget.scope === 'agent')).toMatchObject({
            target: 'reviewer',
            monthlyCapUsd: 5,
            enabled: false,
        });

        // Agents: markdown file + synced DB row with heartbeat/wake settings.
        const reviewerText = readFileSync(join(betaRepo, '.akoso', 'agents', 'reviewer.md'), 'utf8');
        expect(reviewerText).toContain('role: verifier');
        expect(reviewerText).toContain('heartbeat: 15');
        expect(reviewerText).toContain('wake_on: [assigned, approved]');
        expect(reviewerText).toContain('server-github');
        expect(reviewerText).toContain(`\${secret:GITHUB_TOKEN}`);
        expect(reviewerText).toContain('Review carefully.');
        const synced = newAgentRepository({ DB: db }).get('beta', 'reviewer');
        expect(synced).toMatchObject({
            name: 'reviewer',
            manager: 'lead',
            heartbeatMin: 15,
            wakeTriggers: ['assigned', 'approved'],
            mcp: {
                github: {
                    command: 'npx',
                    args: ['-y', 'server-github'],
                    env: { GITHUB_TOKEN: `\${secret:GITHUB_TOKEN}` },
                },
            },
            instructions: 'Review carefully.',
        });

        // Skills: nested text files written; binary absent.
        expect(readFileSync(join(betaRepo, '.akoso', 'skills', 'repo-skill', 'SKILL.md'), 'utf8')).toContain(
            'name: repo-skill'
        );
        expect(
            readFileSync(join(betaRepo, '.akoso', 'skills', 'repo-skill', 'references', 'checklist.md'), 'utf8')
        ).toBe('Check tests.');
        expect(existsSync(join(betaRepo, '.akoso', 'skills', 'repo-skill', 'image.bin'))).toBe(false);

        // Routines: fresh secret, template preserved.
        const betaRoutine = newRoutineRepository({ DB: db }).list({ project: 'beta', name: 'daily' })[0];
        expect(betaRoutine).toBeTruthy();
        expect(betaRoutine?.webhookSecret).not.toBe(sourceRoutine.webhookSecret);
        expect(betaRoutine?.webhookSecret).toMatch(/^[0-9a-f]{64}$/);
        expect(betaRoutine).toMatchObject({
            cron: '0 9 * * *',
            assignee: 'reviewer',
            enabled: false,
        });
        expect(betaRoutine?.issueTemplate.body).toBe('Check status');

        // Policy config replaced and budgets remapped to beta.
        expect(loadProject(betaRepo).policy).toEqual({ security: ['reviewer', 'verifier'], docs: [] });
        const allBudgets = budgets.list();
        expect(allBudgets.find((budget) => budget.scope === 'project' && budget.target === 'beta')).toMatchObject({
            monthlyCapUsd: 25,
        });
        expect(allBudgets.find((budget) => budget.scope === 'agent' && budget.target === 'reviewer')).toMatchObject({
            monthlyCapUsd: 5,
            enabled: false,
        });
        expect(allBudgets.some((budget) => budget.scope === 'agent' && budget.target === 'unrelated-agent')).toBe(true);
        expect(allBudgets.filter((budget) => budget.scope === 'agent' && budget.target === 'reviewer')).toHaveLength(1);
        expect(allBudgets.some((budget) => budget.scope === 'project' && budget.target === 'app')).toBe(true);

        // No secrets copied into beta.
        const betaSecrets = db.query('SELECT * FROM secrets WHERE project = ?').all('beta');
        expect(betaSecrets).toHaveLength(0);
        expect(secrets.list('beta')).toEqual([]);

        // Config history records agent files and policy config for the importer.
        const entries = history.list({ project: 'beta' });
        expect(
            entries.some(
                (entry) => entry.target === 'agent' && entry.who === 'ada' && entry.path.includes('reviewer.md')
            )
        ).toBe(true);
        expect(
            entries.some(
                (entry) => entry.target === 'config' && entry.who === 'ada' && entry.action === 'import template'
            )
        ).toBe(true);

        // Re-import updates routines by name and rotates the webhook secret again.
        const again = importProjectTemplate({
            db,
            project: { name: 'beta', path: betaRepo },
            template: { ...template, routines: [{ ...template.routines[0], cron: '0 10 * * *' }] },
        });
        expect(again.routines).toEqual({ created: [], updated: ['daily'] });
        const betaRoutines = newRoutineRepository({ DB: db }).list({ project: 'beta' });
        expect(betaRoutines).toHaveLength(1);
        expect(betaRoutines[0]?.cron).toBe('0 10 * * *');
        expect(betaRoutines[0]?.webhookSecret).not.toBe(betaRoutine?.webhookSecret);
        expect(betaRoutines[0]?.webhookSecret).not.toBe(sourceRoutine.webhookSecret);
    });

    test('rejects invalid templates, traversal paths and unknown versions before writing', () => {
        expectAppError(() => parseProjectTemplate(null), 'template/invalid', /JSON object/);
        expectAppError(() => parseProjectTemplate({ version: 2 }), 'template/invalid', /unsupported template version/);
        const base: ProjectTemplate = {
            version: 1,
            agents: [],
            skills: [],
            routines: [],
            policy: {},
            budgets: [],
        };
        expect(() => parseProjectTemplate(base)).not.toThrow();
        expectAppError(
            () =>
                parseProjectTemplate({
                    ...base,
                    agents: [
                        {
                            name: '../escape',
                            role: 'builder',
                            runner: 'mock',
                            model: '',
                            skills: [],
                            manager: null,
                            timeout_min: 10,
                            heartbeat: 0,
                            wake_on: [],
                            instructions: '',
                        },
                    ],
                }),
            'template/invalid',
            /invalid agent name/
        );
        expectAppError(
            () =>
                parseProjectTemplate({
                    ...base,
                    skills: [
                        {
                            name: 'review',
                            files: {
                                'SKILL.md': '---\nname: review\n---\nBody',
                                '../outside.txt': 'no',
                            },
                        },
                    ],
                }),
            'template/invalid',
            /\.\./
        );
        expectAppError(
            () =>
                parseProjectTemplate({
                    ...base,
                    skills: [
                        { name: 'review', files: { 'SKILL.md': '---\nname: review\n---\nBody', '/abs.txt': 'no' } },
                    ],
                }),
            'template/invalid',
            /relative path/
        );
        expectAppError(
            () =>
                parseProjectTemplate({
                    ...base,
                    skills: [{ name: 'review', files: { 'a\\b.txt': 'no' } }],
                }),
            'template/invalid',
            /separators/
        );
        expectAppError(
            () =>
                parseProjectTemplate({
                    ...base,
                    skills: [{ name: 'review', files: { 'README.md': 'no skill file' } }],
                }),
            'template/invalid',
            /SKILL\.md/
        );
        expectAppError(
            () =>
                parseProjectTemplate({
                    ...base,
                    skills: [{ name: 'review', files: { 'SKILL.md': '---\nname: other\n---\nBody' } }],
                }),
            'template/invalid',
            /names "other"/
        );
        expectAppError(
            () =>
                parseProjectTemplate({
                    ...base,
                    skills: [{ name: '../bad', files: { 'SKILL.md': '---\nname: bad\n---\nBody' } }],
                }),
            'template/invalid'
        );
        expectAppError(
            () =>
                parseProjectTemplate({
                    ...base,
                    routines: [
                        {
                            name: 'bad',
                            cron: 'not cron',
                            issueTemplate: { title: 'Hi' },
                            assignee: null,
                            enabled: true,
                        },
                    ],
                }),
            'template/invalid',
            /cron/
        );
        expectAppError(() => parseProjectTemplate({ ...base, policy: { docs: 'builder' } }), 'template/invalid');
        expectAppError(
            () =>
                parseProjectTemplate({
                    ...base,
                    budgets: [{ scope: 'portfolio', target: 'default', monthlyCapUsd: 5, enabled: true }],
                }),
            'template/invalid',
            /scope/
        );
        expectAppError(
            () =>
                parseProjectTemplate({
                    ...base,
                    budgets: [{ scope: 'project', target: 'x', monthlyCapUsd: -1, enabled: true }],
                }),
            'template/invalid',
            /monthlyCapUsd/
        );

        // A traversal template must not write anything into beta.
        const bad = {
            ...base,
            skills: [
                {
                    name: 'review',
                    files: { 'SKILL.md': '---\nname: review\n---\nBody', '../../escape.txt': 'bad' },
                },
            ],
        };
        expectAppError(
            () => importProjectTemplate({ db, project: { name: 'beta', path: betaRepo }, template: bad }),
            'template/invalid'
        );
        expect(existsSync(join(betaRepo, '.akoso', 'skills', 'review'))).toBe(false);
        expect(existsSync(join(root, 'escape.txt'))).toBe(false);
        expect(existsSync(join(betaRepo, 'escape.txt'))).toBe(false);
    });
});

describe('global template library', () => {
    test('saves canonical secret-free templates, lists summaries and reads by name', () => {
        const raw = {
            version: 1,
            project: 'app',
            secret: 'should-strip',
            webhookSecret: 'should-strip-too',
            agents: [],
            skills: [],
            routines: [],
            policy: { security: ['verifier'] },
            budgets: [{ scope: 'project', target: 'app', monthlyCapUsd: 10, enabled: true }],
        };
        const saved = saveTemplateToLibrary('starter', raw);
        expect(saved).toEqual({
            name: 'starter',
            version: 1,
            exportedAt: null,
            project: 'app',
            counts: { agents: 0, skills: 0, routines: 0, budgets: 1, policy: 1 },
        });
        const path = join(root, 'config', 'akoso', 'templates', 'starter.json');
        const disk = readFileSync(path, 'utf8');
        expect(disk).not.toContain('should-strip');
        expect(disk).not.toContain('webhookSecret');
        expect(listTemplateLibrary()).toEqual([saved]);
        expect(readTemplateFromLibrary('starter')).toMatchObject({
            version: 1,
            policy: { security: ['verifier'] },
            budgets: [{ scope: 'project', target: 'app', monthlyCapUsd: 10, enabled: true }],
        });
        expectAppError(() => saveTemplateToLibrary('../escape', raw), 'template/invalid', /invalid template name/);
        expectAppError(() => readTemplateFromLibrary('missing'), 'template/not-found');
        // A broken library file is skipped in the list.
        writeFileSync(join(root, 'config', 'akoso', 'templates', 'broken.json'), '{nope');
        expect(listTemplateLibrary().map((item) => item.name)).toEqual(['starter']);
        expectAppError(() => readTemplateFromLibrary('broken'), 'template/invalid');
    });
});
