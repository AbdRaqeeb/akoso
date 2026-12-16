import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { initProject, loadSettings, setConfigKey, updateSettings } from '@akoso/config';
import { runSync } from '@akoso/shared';
import { newTestServer, TEST_ADMIN } from '../utils/server';

let server: Awaited<ReturnType<typeof newTestServer>>;
let repo: string;
let savedConfigHome: string | undefined;
let adminId: string;
// biome-ignore lint/suspicious/noExplicitAny: test helper returns JSON bodies of varying shapes
let owner: { call: (method: string, path: string, json?: unknown) => Promise<{ status: number; body: any }> };
let member: typeof owner;
let viewer: typeof owner;
let outsider: typeof owner;
let admin: typeof owner;

function sh(cwd: string, ...args: string[]) {
    const result = runSync(['git', '-C', cwd, ...args]);
    if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
}

function makeRepo(name: string): string {
    const path = join(server.dir, 'repos', name);
    mkdirSync(path, { recursive: true });
    sh(server.dir, 'init', '-q', '-b', 'main', path);
    sh(path, 'config', 'user.email', 't@example.com');
    sh(path, 'config', 'user.name', 't');
    writeFileSync(join(path, 'README.md'), '# app\n');
    sh(path, 'add', '.');
    sh(path, 'commit', '-q', '-m', 'init');
    initProject(server.db, path, name);
    sh(path, 'add', '-A');
    sh(path, 'commit', '-q', '-m', 'config');
    return path;
}

beforeEach(async () => {
    savedConfigHome = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = join(server?.dir ?? '', 'unused');
    server = await newTestServer();
    process.env.XDG_CONFIG_HOME = join(server.dir, 'config-home');
    repo = makeRepo('alpha');
    makeRepo('beta');
    adminId = server.authAdmin.users().find((u) => u.email === TEST_ADMIN.email)?.id ?? '';

    const olive = await server.createUser({ name: 'Olive', email: 'olive-history@example.com' });
    const miles = await server.createUser({ name: 'Miles', email: 'miles-history@example.com' });
    const vera = await server.createUser({ name: 'Vera', email: 'vera-history@example.com' });
    const otto = await server.createUser({ name: 'Otto', email: 'otto-history@example.com' });
    server.access.grant('alpha', olive.id, 'owner', adminId);
    server.access.grant('alpha', miles.id, 'member', adminId);
    server.access.grant('alpha', vera.id, 'viewer', adminId);
    const bind = (cookie: string) => ({
        call: (method: string, path: string, json?: unknown) =>
            server.call(method, path, json, { headers: { cookie } }),
    });
    owner = bind(olive.cookie);
    member = bind(miles.cookie);
    viewer = bind(vera.cookie);
    outsider = bind(otto.cookie);
    admin = bind(await server.login(TEST_ADMIN.email, TEST_ADMIN.password));
});

afterEach(() => {
    server.close();
    rmSync(server.dir, { recursive: true, force: true });
    if (savedConfigHome === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = savedConfigHome;
});

interface Entry {
    id: number;
    project: string | null;
    target: string;
    path: string;
    snapshot: string;
    previous: string | null;
    diff: string;
    who: string | null;
    action: string;
    message: string;
    createdAt: string;
}

async function historyOf(who: typeof owner, project = 'alpha', query = ''): Promise<Entry[]> {
    const res = await who.call('GET', `/api/config/history?project=${project}${query}`);
    expect(res.status).toBe(200);
    return res.body.data as Entry[];
}

describe('config history API', () => {
    test('settings PATCH records attributed config and agent snapshots; rollback restores and records itself', async () => {
        const saved = await owner.call('PATCH', '/api/projects/alpha/settings', { autopilot: true });
        expect(saved.status).toBe(200);
        let entries = await historyOf(owner);
        const autopilotOn = entries.find((e) => e.action === 'set limits.autopilot');
        expect(autopilotOn).toMatchObject({
            project: 'alpha',
            target: 'config',
            path: '.akoso/config.json',
            who: 'Olive',
        });
        expect(autopilotOn?.snapshot).toContain('"autopilot": true');
        expect(autopilotOn?.diff).toMatch(/-\s+"autopilot": false/);
        expect(autopilotOn?.diff).toMatch(/\+\s+"autopilot": true/);

        const off = await owner.call('PATCH', '/api/projects/alpha/settings', { autopilot: false });
        expect(off.status).toBe(200);
        expect(JSON.parse(readFileSync(join(repo, '.akoso', 'config.json'), 'utf8')).limits.autopilot).toBe(false);

        const rolled = await owner.call('POST', `/api/config/history/${autopilotOn?.id}/rollback`, {});
        expect(rolled.status).toBe(200);
        expect(rolled.body.data.restored.id).toBe(autopilotOn?.id);
        expect(rolled.body.data.entry).toMatchObject({
            project: 'alpha',
            target: 'config',
            path: '.akoso/config.json',
            who: 'Olive',
        });
        expect(rolled.body.data.entry.action).toContain(`rollback of history #${autopilotOn?.id}`);
        expect(JSON.parse(readFileSync(join(repo, '.akoso', 'config.json'), 'utf8')).limits.autopilot).toBe(true);
        entries = await historyOf(owner);
        expect(entries[0]?.id).toBe(rolled.body.data.entry.id);

        // Agent settings via updateAgents record config + agent files; rollback syncs the agents table.
        const modelOne = await owner.call('PATCH', '/api/projects/alpha/settings', {
            agents: { builder: { model: 'model-one' } },
        });
        expect(modelOne.status).toBe(200);
        const builderOne = (await historyOf(owner)).find(
            (e) => e.target === 'agent' && e.path === '.akoso/agents/builder.md' && e.snapshot.includes('model-one')
        );
        expect(builderOne).toMatchObject({ who: 'Olive' });
        expect(builderOne?.diff).toContain('+model: model-one');

        await owner.call('PATCH', '/api/projects/alpha/settings', {
            agents: { builder: { model: 'model-two' } },
        });
        expect(readFileSync(join(repo, '.akoso', 'agents', 'builder.md'), 'utf8')).toContain('model: model-two');
        const agentRolled = await owner.call('POST', `/api/config/history/${builderOne?.id}/rollback`, {});
        expect(agentRolled.status).toBe(200);
        expect(agentRolled.body.data.entry).toMatchObject({ target: 'agent', who: 'Olive' });
        expect(readFileSync(join(repo, '.akoso', 'agents', 'builder.md'), 'utf8')).toContain('model: model-one');
        expect(server.repo.agents.get('alpha', 'builder')?.model).toBe('model-one');

        // An agent approval creates an agent file and records it with the decider's name.
        const approval = server.repo.approvals.create({
            project: 'alpha',
            kind: 'agent',
            subject: 'agent:scout',
            payload: {
                name: 'scout',
                role: 'researcher',
                runner: 'mock',
                model: 'scan',
                instructions: 'Look around.',
            },
        });
        const decided = await owner.call('POST', `/api/approvals/${approval.id}/decide`, { decision: 'approve' });
        expect(decided.status).toBe(200);
        const agentEntry = (await historyOf(owner)).find((e) => e.path === '.akoso/agents/scout.md');
        expect(agentEntry).toMatchObject({
            target: 'agent',
            who: 'Olive',
            action: 'create agent scout',
            previous: null,
        });
        expect(agentEntry?.snapshot).toContain('role: researcher');
        expect(agentEntry?.message).toContain(`approval #${approval.id}`);
    });

    test('history and rollback enforce settings access, hide projects and keep global entries admin-only', async () => {
        await owner.call('PATCH', '/api/projects/alpha/settings', { autopilot: true });
        const alphaEntry = (await historyOf(owner))[0] as Entry;

        // Role matrix on list/read/rollback for alpha.
        expect((await owner.call('GET', '/api/config/history?project=alpha')).status).toBe(200);
        expect((await admin.call('GET', '/api/config/history?project=alpha')).status).toBe(200);
        for (const [role, who] of [
            ['member', member],
            ['viewer', viewer],
        ] as const) {
            expect({ role, list: (await who.call('GET', '/api/config/history?project=alpha')).status }).toEqual({
                role,
                list: 403,
            });
            expect({ role, get: (await who.call('GET', `/api/config/history/${alphaEntry.id}`)).status }).toEqual({
                role,
                get: 403,
            });
            expect({
                role,
                rollback: (await who.call('POST', `/api/config/history/${alphaEntry.id}/rollback`, {})).status,
            }).toEqual({ role, rollback: 403 });
        }
        for (const [role, who] of [
            ['nonmember', outsider],
            ['admin', admin],
            ['owner', owner],
        ] as const) {
            const expected = role === 'nonmember' ? 404 : 200;
            expect({ role, list: (await who.call('GET', '/api/config/history?project=alpha')).status }).toEqual({
                role,
                list: expected,
            });
            expect({ role, get: (await who.call('GET', `/api/config/history/${alphaEntry.id}`)).status }).toEqual({
                role,
                get: expected,
            });
        }
        expect((await outsider.call('POST', `/api/config/history/${alphaEntry.id}/rollback`, {})).status).toBe(404);

        // A beta entry is hidden from alpha's owner in the unfiltered list.
        setConfigKey(join(server.dir, 'repos', 'beta'), 'limits.fix_rounds', 3, {
            history: server.application.services.configHistory,
            actor: 'Ada',
            project: 'beta',
            action: 'set limits.fix_rounds',
        });

        // Global settings entries: admin only, including unfiltered list and rollback.
        updateSettings(
            { retention: { runs_days: 14 } },
            { history: server.application.services.configHistory, actor: 'Ada', project: null }
        );
        const globalEntry = server.application.services.configHistory
            .list()
            .find((e) => e.project === null && e.target === 'settings') as Entry;
        expect(globalEntry).toBeTruthy();
        updateSettings(
            { retention: { runs_days: 9 } },
            { history: server.application.services.configHistory, actor: 'Ada', project: null }
        );

        const ownerList = await owner.call('GET', '/api/config/history');
        expect(ownerList.status).toBe(200);
        const ownerEntries = ownerList.body.data as Entry[];
        expect(ownerEntries.every((e) => e.project === 'alpha')).toBe(true);
        expect(ownerEntries.some((e) => e.project === 'beta')).toBe(false);
        expect(ownerEntries.some((e) => e.project === null)).toBe(false);

        const adminList = await admin.call('GET', '/api/config/history?limit=200');
        expect(adminList.status).toBe(200);
        const adminEntries = adminList.body.data as Entry[];
        expect(adminEntries.some((e) => e.project === 'beta')).toBe(true);
        expect(adminEntries.some((e) => e.project === null && e.target === 'settings')).toBe(true);
        expect(adminEntries.some((e) => e.project === 'alpha')).toBe(true);

        expect((await owner.call('GET', `/api/config/history/${globalEntry.id}`)).status).toBe(403);
        expect((await owner.call('POST', `/api/config/history/${globalEntry.id}/rollback`, {})).status).toBe(403);
        const globalRolled = await admin.call('POST', `/api/config/history/${globalEntry.id}/rollback`, {});
        expect(globalRolled.status).toBe(200);
        expect(globalRolled.body.data.entry).toMatchObject({ project: null, target: 'settings', who: 'Ada' });
        expect(loadSettings().retention.runs_days).toBe(14);

        // Query validation and unknown entries.
        expect((await admin.call('GET', '/api/config/history?limit=0')).status).toBe(400);
        expect((await admin.call('GET', '/api/config/history?target=nope')).status).toBe(400);
        expect((await admin.call('GET', '/api/config/history/9999')).status).toBe(404);
        expect((await admin.call('POST', '/api/config/history/9999/rollback', {})).status).toBe(404);
        expect((await admin.call('GET', '/api/config/history?project=ghost')).status).toBe(404);
        expect((await admin.call('GET', '/api/config/history/abc')).status).toBe(404);
    });
});
