import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Database, openDb } from '@akoso/db';
import { isAppError, nowIso } from '@akoso/shared';
import { type AccessUser, createRepositories, createServices, type Services } from '../src';

let dir: string;
let db: Database;
let services: Services;
let repo: ReturnType<typeof createRepositories>;
let admin: AccessUser;
let owner: AccessUser;
let outsider: AccessUser;

function addProject(name: string): void {
    const now = nowIso();
    db.run('INSERT INTO projects (name, path, created_at, updated_at) VALUES (?, ?, ?, ?)', [
        name,
        `/${name}`,
        now,
        now,
    ]);
}

function addUser(id: string, role: string | null): AccessUser {
    const now = nowIso();
    db.run(
        `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, role)
         VALUES (?, ?, ?, 0, ?, ?, ?)`,
        [id, id, `${id}@example.com`, now, now, role]
    );
    return { id, name: id, email: `${id}@example.com`, role };
}

function upsertAgent(
    project: string,
    name: string,
    role: string,
    manager: string | null,
    extra: { paused?: boolean } = {}
): void {
    repo.agents.upsert(project, {
        name,
        role,
        runner: 'mock',
        model: 'm1',
        skills: [],
        manager,
        timeoutMin: 10,
        heartbeatMin: 0,
        wakeTriggers: [],
        instructions: '',
        source: 'file',
    });
    if (extra.paused) repo.agents.setPaused(project, name, true);
}

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'akoso-org-'));
    db = openDb(join(dir, 'test.db'));
    addProject('alpha');
    addProject('beta');
    addProject('gamma');
    repo = createRepositories(db);
    services = createServices(repo, { db });
    admin = addUser('ada', 'admin');
    owner = addUser('olive', null);
    outsider = addUser('otto', null);
    repo.access.addMember({ project: 'alpha', userId: owner.id, role: 'owner', addedBy: admin.id });
});

afterEach(() => {
    db.close(true);
    rmSync(dir, { recursive: true, force: true });
});

describe('org chart service', () => {
    test('trees agents by manager with status, current task and open counts', () => {
        upsertAgent('alpha', 'lead', 'lead', null);
        upsertAgent('alpha', 'builder', 'builder', 'lead');
        upsertAgent('alpha', 'qa', 'verifier', 'ghost');
        upsertAgent('alpha', 'sleeper', 'researcher', 'lead', { paused: true });
        upsertAgent('beta', 'helper', 'builder', 'lead');

        const active = repo.issue.create({ project: 'alpha', key: 'T-1', title: 'Build auth', status: 'todo' });
        repo.issue.create({
            project: 'alpha',
            key: 'T-2',
            title: 'Ship login form',
            status: 'in_progress',
            assignee: 'builder',
            priority: 1,
        });
        repo.issue.create({ project: 'alpha', key: 'T-3', title: 'Write docs', status: 'todo', assignee: 'qa' });
        repo.issue.create({ project: 'alpha', key: 'T-4', title: 'Done work', status: 'done', assignee: 'builder' });
        repo.issue.create({
            project: 'alpha',
            key: 'T-5',
            title: 'Sleeping task',
            status: 'in_progress',
            assignee: 'sleeper',
        });
        // Active run for lead via agent, with a less-titled issue behind it.
        repo.run.create({
            project: 'alpha',
            task: 'T-1',
            issueId: active.id,
            state: 'building',
            agent: 'lead',
            data: { title: 'Lead run' },
        });
        // Active run resolved through the issue assignee.
        repo.run.create({
            project: 'alpha',
            task: 'T-2',
            state: 'verifying',
            data: { title: 'Verify login' },
        });

        const chart = services.org.chart(admin, {});
        expect(chart.projects).toEqual(['alpha', 'beta', 'gamma']);
        expect(chart.counts).toEqual({ total: 5, working: 2, idle: 2, paused: 1 });

        const byName = new Map(chart.agents.map((agent) => [`${agent.project}/${agent.name}`, agent]));
        expect(byName.get('alpha/lead')).toMatchObject({
            status: 'working',
            working: true,
            role: 'lead',
            runner: 'mock',
            model: 'm1',
            currentTask: { kind: 'run', key: 'T-1', title: 'Build auth', status: 'building' },
        });
        expect(byName.get('alpha/builder')).toMatchObject({
            status: 'working',
            currentTask: { kind: 'run', key: 'T-2', title: 'Ship login form', status: 'verifying' },
            openAssignedIssues: 1,
            manager: { project: 'alpha', name: 'lead' },
        });
        expect(byName.get('alpha/qa')).toMatchObject({
            status: 'idle',
            working: false,
            currentTask: { kind: 'issue', key: 'T-3', status: 'todo' },
            openAssignedIssues: 1,
            manager: null,
        });
        expect(byName.get('alpha/sleeper')).toMatchObject({
            status: 'paused',
            paused: true,
            manager: { project: 'alpha', name: 'lead' },
        });
        expect(byName.get('beta/helper')).toMatchObject({
            status: 'idle',
            manager: { project: 'alpha', name: 'lead' },
        });

        // Roots: lead (with builder, sleeper and cross-project helper), qa (unknown manager).
        const rootNames = chart.roots.map((node) => `${node.project}/${node.name}`);
        expect(rootNames).toEqual(['alpha/lead', 'alpha/qa']);
        expect(chart.roots[0]?.children.map((node) => `${node.project}/${node.name}`)).toEqual([
            'alpha/builder',
            'alpha/sleeper',
            'beta/helper',
        ]);
        expect(chart.roots[1]?.children).toEqual([]);
    });

    test('breaks manager cycles and filters by visible projects and portfolios', () => {
        upsertAgent('alpha', 'a', 'builder', 'b');
        upsertAgent('alpha', 'b', 'builder', 'a');
        upsertAgent('beta', 'hidden', 'builder', null);
        const mobile = services.portfolios.create(admin, { name: 'Mobile' });
        services.portfolios.assignProject(admin, mobile.id, 'alpha');
        services.portfolios.assignProject(admin, mobile.id, 'beta');

        const adminChart = services.org.chart(admin, {});
        expect(adminChart.roots.map((node) => node.name).sort()).toEqual(['a', 'b', 'hidden']);

        // Owner only sees alpha.
        const ownerChart = services.org.chart(owner, {});
        expect(ownerChart.projects).toEqual(['alpha']);
        expect(ownerChart.agents.map((agent) => agent.name).sort()).toEqual(['a', 'b']);
        // Portfolio filter intersects visibility.
        const ownerPortfolio = services.org.chart(owner, { portfolio: 'mobile' });
        expect(ownerPortfolio.projects).toEqual(['alpha']);
        expect(ownerPortfolio.portfolioId).toBe('mobile');

        // Explicit project and portfolio filters.
        expect(services.org.chart(admin, { project: 'beta' }).agents.map((a) => a.name)).toEqual(['hidden']);
        expect(services.org.chart(admin, { portfolio: 'mobile' }).projects).toEqual(['alpha', 'beta']);
        expect(services.org.chart(outsider, {})).toMatchObject({ projects: [], agents: [], roots: [] });

        // Hidden project, hidden portfolio and unknown portfolio are 404s.
        for (const call of [
            () => services.org.chart(owner, { project: 'beta' }),
            () => services.org.chart(outsider, { portfolio: 'mobile' }),
            () => services.org.chart(admin, { portfolio: 'ghost' }),
            () => services.org.chart(admin, { project: 'ghost' }),
            () => services.org.chart(admin, { portfolio: 'mobile', project: 'gamma' }),
        ]) {
            try {
                call();
                throw new Error('expected not-found');
            } catch (error) {
                expect(isAppError(error)).toBe(true);
                expect(String((error as Error).message)).toContain('no ');
            }
        }
    });
});
