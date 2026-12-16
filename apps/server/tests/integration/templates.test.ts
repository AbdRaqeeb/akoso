import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { initProject, setConfigKey } from '@akoso/config';
import type { ProjectTemplate, TemplateImportResult, TemplateLibrarySummary } from '@akoso/core';
import { runSync } from '@akoso/shared';
import { newTestServer, TEST_ADMIN } from '../utils/server';

let server: Awaited<ReturnType<typeof newTestServer>>;
let savedEnv: NodeJS.ProcessEnv;
let adminCookieValue = '';

function sh(cwd: string, ...args: string[]) {
    const result = runSync(['git', '-C', cwd, ...args]);
    if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
}

function addRepo(name: string): string {
    const repo = join(server.dir, 'repos', name);
    mkdirSync(repo, { recursive: true });
    sh(server.dir, 'init', '-q', '-b', 'main', repo);
    sh(repo, 'config', 'user.email', 'test@example.com');
    sh(repo, 'config', 'user.name', 'Test');
    writeFileSync(join(repo, 'README.md'), '# app\n');
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-q', '-m', 'init');
    initProject(server.db, repo, name);
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-q', '-m', 'akoso init');
    return repo;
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

async function admin() {
    if (!adminCookieValue) adminCookieValue = await server.login(TEST_ADMIN.email, TEST_ADMIN.password);
    return as(adminCookieValue);
}

function as(cookie: string) {
    return {
        call: (method: string, path: string, json?: unknown) =>
            server.call(method, path, json, { headers: { cookie } }),
    };
}

const baseTemplate = (): ProjectTemplate => ({
    version: 1,
    agents: [],
    skills: [],
    routines: [],
    policy: {},
    budgets: [],
});

beforeEach(async () => {
    adminCookieValue = '';
    savedEnv = { ...process.env };
    server = await newTestServer();
    process.env.XDG_CONFIG_HOME = join(server.dir, 'config');
    process.env.XDG_DATA_HOME = join(server.dir, 'data');
    process.env.LOCALAPPDATA = join(server.dir, 'local');
    addRepo('alpha');
    addRepo('beta');
});

afterEach(() => {
    process.env = savedEnv;
    server.close();
    rmSync(server.dir, { recursive: true, force: true });
});

describe('templates API', () => {
    test('exports and imports templates without secrets, validates and records history/activity', async () => {
        const adminCall = await admin();
        const alpha = join(server.dir, 'repos', 'alpha');
        const beta = join(server.dir, 'repos', 'beta');

        writeFileSync(
            join(alpha, '.akoso', 'agents', 'reviewer.md'),
            [
                '---',
                'role: verifier',
                'runner: mock',
                'model: model-r',
                'skills: [shared-api]',
                'manager: lead',
                'timeout_min: 20',
                'heartbeat: 30',
                'wake_on: [assigned, commented]',
                '---',
                '',
                'Review API changes.',
            ].join('\n')
        );
        writeSkill(join(alpha, '.akoso', 'skills', 'repo-api'), 'repo-api', 'Repo skill', {
            'references/rules.md': 'Rules.',
        });
        writeSkill(join(server.dir, 'config', 'akoso', 'skills', 'shared-api'), 'shared-api', 'Shared skill');
        setConfigKey(alpha, 'policy', { security: ['reviewer'] });

        const routine = server.application.services.routines.create(
            {
                project: 'alpha',
                name: 'Daily',
                cron: '0 9 * * *',
                issueTemplate: { title: 'Daily {{date}}', body: 'Body', labels: ['ops'] },
                assignee: 'reviewer',
                enabled: true,
            },
            'admin'
        );
        server.application.services.budget.set({ scope: 'project', target: 'alpha', monthlyCapUsd: 25 }, 'admin');
        server.application.services.budget.set({ scope: 'agent', target: 'reviewer', monthlyCapUsd: 5 }, 'admin');
        server.application.services.budget.set({ scope: 'agent', target: 'unrelated', monthlyCapUsd: 99 }, 'admin');

        const secretValue = 'API_TEMPLATE_SECRET_VALUE_456789';
        const savedSecret = await adminCall.call('POST', '/api/projects/alpha/secrets', {
            name: 'API_KEY',
            value: secretValue,
        });
        expect(savedSecret.status).toBe(201);
        const stored = server.db.query('SELECT ciphertext, iv FROM secrets WHERE project = ?').get('alpha') as {
            ciphertext: string;
            iv: string;
        };

        const exported = await adminCall.call('GET', '/api/projects/alpha/template');
        expect(exported.status).toBe(200);
        const template = exported.body.data as ProjectTemplate;
        const raw = JSON.stringify(template);
        expect(template.version).toBe(1);
        expect(template.agents.find((agent) => agent.name === 'reviewer')).toMatchObject({
            heartbeat: 30,
            wake_on: ['assigned', 'commented'],
            instructions: 'Review API changes.',
        });
        expect(template.skills.map((skill) => skill.name).sort()).toEqual(['repo-api', 'shared-api']);
        expect(template.routines).toHaveLength(1);
        expect(template.routines[0]).toMatchObject({ name: 'Daily', cron: '0 9 * * *' });
        expect(template.policy).toEqual({ security: ['reviewer'] });
        expect(template.budgets).toEqual([
            { scope: 'agent', target: 'reviewer', monthlyCapUsd: 5, enabled: true },
            { scope: 'project', target: 'alpha', monthlyCapUsd: 25, enabled: true },
        ]);
        expect(raw).not.toContain(secretValue);
        expect(raw).not.toContain(stored.ciphertext);
        expect(raw).not.toContain(stored.iv);
        expect(raw).not.toContain(routine.webhookSecret);
        expect(raw).not.toContain('webhookSecret');

        const imported = await adminCall.call('POST', '/api/projects/beta/template/import', { template });
        expect(imported.status).toBe(200);
        const summary = imported.body.data as TemplateImportResult;
        expect(summary.project).toBe('beta');
        expect(summary.agents).toContain('reviewer');
        expect(summary.routines).toEqual({ created: ['Daily'], updated: [] });
        expect(summary.budgets.find((budget) => budget.scope === 'project')?.target).toBe('beta');

        expect(readFileSync(join(beta, '.akoso', 'agents', 'reviewer.md'), 'utf8')).toContain('Review API changes.');
        expect(readFileSync(join(beta, '.akoso', 'skills', 'repo-api', 'references', 'rules.md'), 'utf8')).toBe(
            'Rules.'
        );
        expect(existsSync(join(beta, '.akoso', 'skills', 'shared-api', 'SKILL.md'))).toBe(true);
        const betaRoutine = server.application.services.routines.list({ project: 'beta', name: 'Daily' })[0];
        expect(betaRoutine).toBeTruthy();
        expect(betaRoutine?.webhookSecret).not.toBe(routine.webhookSecret);
        expect(betaRoutine?.webhookSecret).toMatch(/^[0-9a-f]{64}$/);
        expect(server.application.services.budget.getByScopeTarget('project', 'beta')?.monthlyCapUsd).toBe(25);
        expect(server.application.services.budget.getByScopeTarget('agent', 'reviewer')?.monthlyCapUsd).toBe(5);
        expect(server.db.query('SELECT * FROM secrets WHERE project = ?').all('beta')).toHaveLength(0);

        // Activity and config history record the import attributed to the signed-in user.
        const activity = server.repo.activity.list({ project: 'beta', limit: 20 });
        expect(activity.some((item) => item.kind === 'template.imported' && item.actor === 'Ada')).toBe(true);
        const history = await adminCall.call('GET', '/api/config/history?project=beta');
        expect(history.status).toBe(200);
        const entries = history.body.data as { target: string; path: string; who: string }[];
        expect(
            entries.some(
                (entry) => entry.target === 'agent' && entry.path.includes('reviewer.md') && entry.who === 'Ada'
            )
        ).toBe(true);
        expect(entries.some((entry) => entry.target === 'config' && entry.who === 'Ada')).toBe(true);

        // JSON body variant: raw template instead of { template }.
        const rawBody = await adminCall.call('POST', '/api/projects/beta/template/import', {
            ...baseTemplate(),
            policy: { docs: [] },
        });
        expect(rawBody.status).toBe(200);
        expect((rawBody.body.data as TemplateImportResult).policy).toEqual({ docs: [] });

        // Validation errors return 400 without writing files.
        const badVersion = await adminCall.call('POST', '/api/projects/beta/template/import', {
            version: 5,
            agents: [],
            skills: [],
            routines: [],
            policy: {},
            budgets: [],
        });
        expect(badVersion.status).toBe(400);
        expect(badVersion.body.message).toContain('unsupported template version');

        const traversal = await adminCall.call('POST', '/api/projects/beta/template/import', {
            ...baseTemplate(),
            skills: [
                {
                    name: 'evil',
                    files: { 'SKILL.md': '---\nname: evil\n---\nBody', '../escape.txt': 'no' },
                },
            ],
        });
        expect(traversal.status).toBe(400);
        expect(existsSync(join(beta, '.akoso', 'skills', 'evil'))).toBe(false);
        expect(existsSync(join(server.dir, 'escape.txt'))).toBe(false);
    });

    test('enforces project settings and hidden projects on export/import', async () => {
        const adminCall = await admin();
        const alpha = join(server.dir, 'repos', 'alpha');
        writeFileSync(
            join(alpha, '.akoso', 'agents', 'custom.md'),
            ['---', 'role: builder', 'runner: mock', 'model:', 'skills: []', 'timeout_min: 15', '---', '', 'Hi.'].join(
                '\n'
            )
        );
        const owner = await server.createUser({
            name: 'Owner',
            email: 'owner-tpl@example.com',
            project: { name: 'alpha', role: 'owner' },
        });
        const member = await server.createUser({
            name: 'Member',
            email: 'member-tpl@example.com',
            project: { name: 'alpha', role: 'member' },
        });
        const viewer = await server.createUser({
            name: 'Viewer',
            email: 'viewer-tpl@example.com',
            project: { name: 'alpha', role: 'viewer' },
        });
        const outsider = await server.createUser({ name: 'Outsider', email: 'outsider-tpl@example.com' });

        // Settings permission required for export and import; hidden projects are 404.
        expect((await as(viewer.cookie).call('GET', '/api/projects/alpha/template')).status).toBe(403);
        expect((await as(member.cookie).call('GET', '/api/projects/alpha/template')).status).toBe(403);
        expect((await as(owner.cookie).call('GET', '/api/projects/alpha/template')).status).toBe(200);
        expect((await as(outsider.cookie).call('GET', '/api/projects/alpha/template')).status).toBe(404);
        expect((await as(outsider.cookie).call('GET', '/api/projects/ghost/template')).status).toBe(404);
        expect((await as(owner.cookie).call('GET', '/api/projects/beta/template')).status).toBe(404);

        const template = (await adminCall.call('GET', '/api/projects/alpha/template')).body.data as ProjectTemplate;
        expect((await as(viewer.cookie).call('POST', '/api/projects/alpha/template/import', { template })).status).toBe(
            403
        );
        expect((await as(member.cookie).call('POST', '/api/projects/alpha/template/import', { template })).status).toBe(
            403
        );
        expect(
            (await as(outsider.cookie).call('POST', '/api/projects/alpha/template/import', { template })).status
        ).toBe(404);
        expect((await as(owner.cookie).call('POST', '/api/projects/alpha/template/import', { template })).status).toBe(
            200
        );

        // Agent-scope budgets are instance-admin only, even for a project owner importing into their own project.
        const withAgentBudget: ProjectTemplate = {
            ...template,
            budgets: [...template.budgets, { scope: 'agent', target: 'custom', monthlyCapUsd: 12, enabled: true }],
        };
        const forbidden = await as(owner.cookie).call('POST', '/api/projects/alpha/template/import', {
            template: withAgentBudget,
        });
        expect(forbidden.status).toBe(403);
        expect(forbidden.body.message).toContain('instance admin');
        const ownerNoAgent = {
            ...withAgentBudget,
            budgets: withAgentBudget.budgets.filter((budget) => budget.scope !== 'agent'),
        };
        expect(
            (await as(owner.cookie).call('POST', '/api/projects/alpha/template/import', { template: ownerNoAgent }))
                .status
        ).toBe(200);
        expect(
            (await adminCall.call('POST', '/api/projects/alpha/template/import', { template: withAgentBudget })).status
        ).toBe(200);
        expect(server.application.services.budget.getByScopeTarget('agent', 'custom')?.monthlyCapUsd).toBe(12);
    });

    test('template library lists for signed-in users, saves for admins only and imports into visible projects', async () => {
        const adminCall = await admin();
        const alpha = join(server.dir, 'repos', 'alpha');
        const beta = join(server.dir, 'repos', 'beta');
        writeSkill(join(alpha, '.akoso', 'skills', 'repo-lib'), 'repo-lib', 'Library skill');
        setConfigKey(alpha, 'policy', { docs: ['verifier'] });
        server.application.services.budget.set({ scope: 'project', target: 'alpha', monthlyCapUsd: 15 }, 'admin');

        const owner = await server.createUser({
            name: 'Owner',
            email: 'owner-lib@example.com',
            project: { name: 'alpha', role: 'owner' },
        });
        const viewer = await server.createUser({
            name: 'Viewer',
            email: 'viewer-lib@example.com',
            project: { name: 'alpha', role: 'viewer' },
        });
        const outsider = await server.createUser({ name: 'Outsider', email: 'outsider-lib@example.com' });

        expect((await as(viewer.cookie).call('GET', '/api/templates')).status).toBe(200);
        expect((await as(outsider.cookie).call('GET', '/api/templates')).status).toBe(200);
        expect((await as(owner.cookie).call('POST', '/api/templates', { name: 'nope', project: 'alpha' })).status).toBe(
            403
        );
        expect(
            (await as(viewer.cookie).call('POST', '/api/templates', { name: 'nope', project: 'alpha' })).status
        ).toBe(403);

        // Admin saves the current project as a library template.
        const saved = await adminCall.call('POST', '/api/templates', { name: 'starter', project: 'alpha' });
        expect(saved.status).toBe(201);
        expect(saved.body.data as TemplateLibrarySummary).toMatchObject({
            name: 'starter',
            version: 1,
            project: 'alpha',
            counts: { skills: 1, budgets: 1, policy: 1 },
        });
        const list = await as(viewer.cookie).call('GET', '/api/templates');
        expect(list.status).toBe(200);
        expect((list.body.data as TemplateLibrarySummary[]).map((item) => item.name)).toEqual(['starter']);

        const full = await as(viewer.cookie).call('GET', '/api/templates/starter');
        expect(full.status).toBe(200);
        expect((full.body.data as ProjectTemplate).policy).toEqual({ docs: ['verifier'] });
        expect((await as(viewer.cookie).call('GET', '/api/templates/missing')).status).toBe(404);

        // Save raw template: canonical shape drops unknown secret-like fields.
        const rawSave = await adminCall.call('POST', '/api/templates', {
            name: 'raw-one',
            template: {
                ...baseTemplate(),
                webhookSecret: 'must-not-be-stored',
                secret: 'also-stripped',
            },
        });
        expect(rawSave.status).toBe(201);
        const disk = readFileSync(join(server.dir, 'config', 'akoso', 'templates', 'raw-one.json'), 'utf8');
        expect(disk).not.toContain('must-not-be-stored');
        expect(disk).not.toContain('also-stripped');
        expect(
            (await adminCall.call('POST', '/api/templates', { name: '../bad', template: baseTemplate() })).status
        ).toBe(400);
        expect((await adminCall.call('POST', '/api/templates', { name: 'bad', template: { version: 9 } })).status).toBe(
            400
        );
        expect((await adminCall.call('POST', '/api/templates', { name: 'empty' })).status).toBe(400);

        // Library import: needs settings on the target project; hidden projects are 404.
        expect(
            (await as(viewer.cookie).call('POST', '/api/templates/starter/import', { project: 'alpha' })).status
        ).toBe(403);
        expect(
            (await as(outsider.cookie).call('POST', '/api/templates/starter/import', { project: 'alpha' })).status
        ).toBe(404);
        expect((await as(owner.cookie).call('POST', '/api/templates/starter/import', { project: 'beta' })).status).toBe(
            404
        );
        expect((await as(owner.cookie).call('POST', '/api/templates/starter/import', {})).status).toBe(400);
        expect(
            (await as(owner.cookie).call('POST', '/api/templates/missing/import', { project: 'alpha' })).status
        ).toBe(404);

        const imported = await as(owner.cookie).call('POST', '/api/templates/starter/import', { project: 'alpha' });
        expect(imported.status).toBe(200);
        const result = imported.body.data as TemplateImportResult;
        expect(result.project).toBe('alpha');
        expect(result.skills).toContain('repo-lib');
        expect(
            server.repo.activity.list({ project: 'alpha', limit: 10 }).some((item) => item.kind === 'template.imported')
        ).toBe(true);
        const betaImport = await adminCall.call('POST', '/api/templates/starter/import', { project: 'beta' });
        expect(betaImport.status).toBe(200);
        expect(readFileSync(join(beta, '.akoso', 'skills', 'repo-lib', 'SKILL.md'), 'utf8')).toContain('repo-lib');
    });
});
