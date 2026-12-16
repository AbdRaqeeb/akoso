import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerProject } from '@akoso/config';
import { runSync } from '@akoso/shared';
import { newTestServer, TEST_ADMIN } from '../utils/server';

let server: Awaited<ReturnType<typeof newTestServer>>;

function sh(cwd: string, ...args: string[]) {
    const result = runSync(['git', '-C', cwd, ...args]);
    if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
}

function addRepo(name: string): string {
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
                agents: { builder: { runner: 'claude', model: 'cfg-model', timeout_min: 60 } },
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
            'model: file-model',
            'skills: [tests]',
            'manager: lead',
            'timeout_min: 15',
            '---',
            '',
            'File builder instructions.',
            '',
        ].join('\n')
    );
    writeFileSync(
        join(repo, '.akoso', 'agents', 'reviewer.md'),
        [
            '---',
            'role: verifier',
            'runner: mock',
            'model: review-model',
            'skills: [security]',
            'timeout_min: 25',
            'mcp:',
            '  docs:',
            '    command: docs-mcp',
            `    args: ["--token", "\${secret:DOCS_TOKEN}"]`,
            '---',
            '',
            'Review carefully.',
            '',
        ].join('\n')
    );
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-q', '-m', 'init');
    registerProject(server.db, repo, name);
    return repo;
}

beforeEach(async () => {
    server = await newTestServer();
});
afterEach(() => {
    server.close();
    rmSync(server.dir, { recursive: true, force: true });
});

describe('agents API', () => {
    test('lists synced agents, shows instructions, preserves paused across sync, and allows issues to name an agent', async () => {
        const repo = addRepo('team');
        const list = await server.call('GET', '/api/projects/team/agents');
        expect(list.status).toBe(200);
        const agents = list.body.data as {
            name: string;
            role: string;
            runner: string;
            model: string;
            skills: string[];
            manager: string | null;
            timeoutMin: number;
            instructions: string;
            paused: boolean;
            source: string;
            mcp?: Record<string, unknown>;
        }[];
        expect(agents.map((a) => a.name)).toEqual(['builder', 'lead', 'researcher', 'reviewer']);
        expect(agents.find((a) => a.name === 'builder')).toMatchObject({
            role: 'builder',
            runner: 'mock',
            model: 'file-model',
            skills: ['tests'],
            manager: 'lead',
            timeoutMin: 15,
            paused: false,
            source: 'file',
            instructions: 'File builder instructions.',
        });
        expect(agents.find((a) => a.name === 'researcher')).toMatchObject({ source: 'config', paused: false });
        expect(agents.find((a) => a.name === 'reviewer')).toMatchObject({
            role: 'verifier',
            manager: null,
            skills: ['security'],
            timeoutMin: 25,
            mcp: { docs: { command: 'docs-mcp', args: ['--token', `\${secret:DOCS_TOKEN}`] } },
        });

        const one = await server.call('GET', '/api/projects/team/agents/builder');
        expect(one.status).toBe(200);
        expect(one.body.data.instructions).toBe('File builder instructions.');
        expect((await server.call('GET', '/api/projects/team/agents/ghost')).status).toBe(404);

        const paused = await server.call('PATCH', '/api/projects/team/agents/builder', { paused: true });
        expect(paused.status).toBe(200);
        expect(paused.body.data).toMatchObject({ name: 'builder', paused: true });
        expect((await server.call('PATCH', '/api/projects/team/agents/builder', { paused: 'yes' })).status).toBe(400);
        expect((await server.call('PATCH', '/api/projects/team/agents/ghost', { paused: true })).status).toBe(404);
        const badBody = await server.app.request('/api/projects/team/agents/builder', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: 'not json',
        });
        expect(badBody.status).toBe(400);

        writeFileSync(
            join(repo, '.akoso', 'agents', 'builder.md'),
            '---\nrole: builder\nrunner: mock\nmodel: file-model-2\nskills: []\ntimeout_min: 15\n---\nChanged.\n'
        );
        const after = await server.call('GET', '/api/projects/team/agents/builder');
        expect(after.body.data).toMatchObject({
            model: 'file-model-2',
            instructions: 'Changed.',
            paused: true,
        });

        const issue = await server.call('POST', '/api/projects/team/issues', {
            title: 'Assigned work',
            assignee: 'reviewer',
        });
        expect(issue.status).toBe(201);
        expect(issue.body.data).toMatchObject({ assignee: 'reviewer' });
    });

    test('view is allowed to project roles, pause/resume is settings-only, and non-members get 404', async () => {
        addRepo('team');
        const admin = server.authAdmin.users().find((u) => u.email === TEST_ADMIN.email);
        const adminId = admin?.id ?? '';
        const owner = await server.createUser({ name: 'Olive', email: 'owner-agents@example.com' });
        const member = await server.createUser({ name: 'Miles', email: 'member-agents@example.com' });
        const viewer = await server.createUser({ name: 'Vera', email: 'viewer-agents@example.com' });
        const outsider = await server.createUser({ name: 'Otto', email: 'outsider-agents@example.com' });
        server.access.grant('team', owner.id, 'owner', adminId);
        server.access.grant('team', member.id, 'member', adminId);
        server.access.grant('team', viewer.id, 'viewer', adminId);
        const call = (cookie: string, method: string, path: string, json?: unknown) =>
            server.call(method, path, json, { headers: { cookie } });

        for (const user of [owner, member, viewer]) {
            expect((await call(user.cookie, 'GET', '/api/projects/team/agents')).status).toBe(200);
        }
        expect((await call(owner.cookie, 'PATCH', '/api/projects/team/agents/builder', { paused: true })).status).toBe(
            200
        );
        expect(
            (await call(member.cookie, 'PATCH', '/api/projects/team/agents/builder', { paused: false })).status
        ).toBe(403);
        expect(
            (await call(viewer.cookie, 'PATCH', '/api/projects/team/agents/builder', { paused: false })).status
        ).toBe(403);
        expect((await call(outsider.cookie, 'GET', '/api/projects/team/agents')).status).toBe(404);
        expect((await call(outsider.cookie, 'GET', '/api/projects/team/agents/builder')).status).toBe(404);
        expect(
            (await call(outsider.cookie, 'PATCH', '/api/projects/team/agents/builder', { paused: false })).status
        ).toBe(404);
    });

    test('pause, resume, reassign and terminate controls require settings, record activity, and settings accepts policy', async () => {
        addRepo('controls');
        const admin = server.authAdmin.users().find((u) => u.email === TEST_ADMIN.email);
        const adminId = admin?.id ?? '';
        const owner = await server.createUser({ name: 'Olive', email: 'owner-controls@example.com' });
        const member = await server.createUser({ name: 'Miles', email: 'member-controls@example.com' });
        const viewer = await server.createUser({ name: 'Vera', email: 'viewer-controls@example.com' });
        const outsider = await server.createUser({ name: 'Otto', email: 'outsider-controls@example.com' });
        server.access.grant('controls', owner.id, 'owner', adminId);
        server.access.grant('controls', member.id, 'member', adminId);
        server.access.grant('controls', viewer.id, 'viewer', adminId);
        const call = (cookie: string, method: string, path: string, json?: unknown) =>
            server.call(method, path, json, { headers: { cookie } });

        const open = await server.call('POST', '/api/projects/controls/issues', {
            title: 'Open task',
            assignee: 'reviewer',
        });
        const done = await server.call('POST', '/api/projects/controls/issues', {
            title: 'Done task',
            assignee: 'reviewer',
            status: 'done',
        });
        expect(open.status).toBe(201);
        expect(done.status).toBe(201);
        const openKey = open.body.data.key as string;
        const doneKey = done.body.data.key as string;

        expect((await call(member.cookie, 'POST', '/api/projects/controls/agents/reviewer/pause')).status).toBe(403);
        expect((await call(viewer.cookie, 'POST', '/api/projects/controls/agents/reviewer/pause')).status).toBe(403);
        expect((await call(outsider.cookie, 'POST', '/api/projects/controls/agents/reviewer/pause')).status).toBe(404);
        expect((await call(outsider.cookie, 'POST', '/api/projects/controls/agents/ghost/pause')).status).toBe(404);

        const paused = await call(owner.cookie, 'POST', '/api/projects/controls/agents/reviewer/pause');
        expect(paused.status).toBe(200);
        expect(paused.body.data).toMatchObject({ name: 'reviewer', paused: true });
        const resumed = await call(owner.cookie, 'POST', '/api/projects/controls/agents/reviewer/resume');
        expect(resumed.status).toBe(200);
        expect(resumed.body.data).toMatchObject({ name: 'reviewer', paused: false });

        expect((await call(owner.cookie, 'POST', '/api/projects/controls/agents/reviewer/reassign', {})).status).toBe(
            400
        );
        expect(
            (await call(owner.cookie, 'POST', '/api/projects/controls/agents/reviewer/reassign', { to: 'ghost' }))
                .status
        ).toBe(404);
        expect(
            (await call(owner.cookie, 'POST', '/api/projects/controls/agents/reviewer/reassign', { to: 'reviewer' }))
                .status
        ).toBe(400);
        expect(
            (await call(member.cookie, 'POST', '/api/projects/controls/agents/reviewer/reassign', { to: 'builder' }))
                .status
        ).toBe(403);
        const moved = await call(owner.cookie, 'POST', '/api/projects/controls/agents/reviewer/reassign', {
            to: 'builder',
        });
        expect(moved.status).toBe(200);
        expect(moved.body.data).toMatchObject({ from: 'reviewer', to: 'builder', count: 1, keys: [openKey] });
        expect((await call(owner.cookie, 'GET', `/api/projects/controls/issues/${openKey}`)).body.data.assignee).toBe(
            'builder'
        );
        expect((await call(owner.cookie, 'GET', `/api/projects/controls/issues/${doneKey}`)).body.data.assignee).toBe(
            'reviewer'
        );

        expect((await call(member.cookie, 'POST', '/api/projects/controls/agents/builder/terminate')).status).toBe(403);
        const terminated = await call(owner.cookie, 'POST', '/api/projects/controls/agents/builder/terminate');
        expect(terminated.status).toBe(200);
        expect(terminated.body.data).toMatchObject({
            agent: { name: 'builder', paused: true },
            stoppedRuns: 0,
            runIds: [],
        });
        expect((await call(owner.cookie, 'POST', '/api/projects/controls/agents/ghost/terminate')).status).toBe(404);

        const kinds = server.repo.activity.list({ project: 'controls', limit: 50 }).map((item) => item.kind);
        expect(kinds).toContain('agent.paused');
        expect(kinds).toContain('agent.resumed');
        expect(kinds).toContain('agent.reassigned');
        expect(kinds).toContain('agent.terminated');
        const reassigned = server.repo.activity
            .list({ project: 'controls', limit: 50 })
            .find((item) => item.kind === 'agent.reassigned');
        expect(reassigned).toMatchObject({ actor: owner.id, task: null, data: { count: 1, issueKeys: [openKey] } });

        const patched = await call(owner.cookie, 'PATCH', '/api/projects/controls/settings', {
            policy: { security: ['verifier', 'security-reviewer'], docs: [] },
        });
        expect(patched.status).toBe(200);
        expect(patched.body.data.policy).toEqual({ security: ['verifier', 'security-reviewer'], docs: [] });
        expect((await call(owner.cookie, 'GET', '/api/settings?project=controls')).body.data.policy).toEqual({
            security: ['verifier', 'security-reviewer'],
            docs: [],
        });
        expect(
            (await call(owner.cookie, 'PATCH', '/api/projects/controls/settings', { policy: { security: 'verifier' } }))
                .status
        ).toBe(400);
    });
});
