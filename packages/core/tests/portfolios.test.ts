import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Database, openDb } from '@akoso/db';
import { isAppError, nowIso } from '@akoso/shared';
import { type AccessUser, createRepositories, createServices, type Problem, type Services } from '../src';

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

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'akoso-portfolios-'));
    db = openDb(join(dir, 'test.db'));
    addProject('alpha');
    addProject('beta');
    addProject('gamma');
    admin = addUser('ada', 'admin');
    owner = addUser('olive', null);
    outsider = addUser('otto', null);
    repo = createRepositories(db);
    repo.access.addMember({ project: 'alpha', userId: owner.id, role: 'owner', addedBy: admin.id });
    services = createServices(repo, {
        db,
        problems: (projects) =>
            projects.map(
                (project) =>
                    ({
                        id: `${project}:fake`,
                        project,
                        task: 'T-1',
                        kind: 'blocked',
                        headline: 'Fake problem',
                        summary: '',
                        next: '',
                        actions: ['unblock'],
                        primary: 'unblock',
                        excerpt: '',
                        hasRun: false,
                    }) as Problem
            ),
    });
});
afterEach(() => {
    db.close(true);
    rmSync(dir, { recursive: true, force: true });
});

describe('portfolio service', () => {
    test('CRUD, mission goals per portfolio, admin-only mutations and visibility filtering', () => {
        const portfolios = services.portfolios;
        const goals = services.goals;
        expect(portfolios.list(admin).map((item) => item.id)).toEqual(['default']);
        expect(portfolios.list(outsider)).toEqual([]);

        try {
            portfolios.create(owner, { name: 'Mobile' });
            throw new Error('expected forbidden');
        } catch (error) {
            expect(isAppError(error, 'access/forbidden')).toBe(true);
        }
        const mobile = portfolios.create(admin, {
            name: 'Mobile',
            description: 'Phone apps',
            missionTitle: 'Great mobile app',
            missionBody: 'Reliable offline experience',
        });
        expect(mobile).toMatchObject({ id: 'mobile', name: 'Mobile', description: 'Phone apps' });
        const mobileMission = goals.mission('mobile');
        expect(mobileMission).toMatchObject({
            project: null,
            portfolioId: 'mobile',
            parentId: null,
            title: 'Great mobile app',
            body: 'Reliable offline experience',
        });
        expect(() => portfolios.create(admin, { name: 'mobile' })).toThrow('already exists');
        // A second mission in the same portfolio is a conflict; another portfolio has its own.
        expect(() => goals.create({ title: 'Second', portfolioId: 'mobile' })).toThrow('mission already exists');
        expect(() => goals.create({ title: 'Unknown', portfolioId: 'ghost' })).toThrow('does not exist');

        const defaultMission = goals.create({ title: 'Default mission' });
        expect(defaultMission.portfolioId).toBe('default');
        const alphaGoal = goals.create({ project: 'alpha', title: 'Alpha goal' });
        expect(alphaGoal.parentId).toBe(defaultMission.id);

        // Assign alpha to Mobile: project goals move under Mobile's mission.
        portfolios.assignProject(admin, 'mobile', 'alpha');
        expect(portfolios.detail(admin, 'mobile').projects.map((p) => p.name)).toEqual(['alpha']);
        expect(goals.require(alphaGoal.id).parentId).toBe(mobileMission?.id ?? -1);
        const mobileTree = goals.tree(['alpha'], 'mobile');
        expect(mobileTree.map((root) => root.id)).toEqual([mobileMission?.id ?? -1]);
        expect(mobileTree[0]?.children.map((child) => child.id)).toEqual([alphaGoal.id]);

        // Owner sees Mobile (alpha is visible) but not Default (beta/gamma are hidden); outsider sees neither.
        expect(portfolios.list(owner).map((item) => item.id)).toEqual(['mobile']);
        const ownerDetail = portfolios.detail(owner, 'mobile');
        expect(ownerDetail.projects.map((p) => p.name)).toEqual(['alpha']);
        expect(portfolios.list(outsider)).toEqual([]);
        expect(() => portfolios.detail(outsider, 'mobile')).toThrow('no portfolio');
        expect(() => portfolios.board(outsider, 'mobile')).toThrow('no portfolio');

        // Moving a project back to default reparents its goals under the default mission.
        portfolios.unassignProject(admin, 'mobile', 'alpha');
        expect(goals.require(alphaGoal.id).parentId).toBe(defaultMission.id);
        expect(portfolios.list(owner).map((item) => item.id)).toEqual(['default']);
        expect(portfolios.list(owner)[0]?.projects).toEqual(['alpha']);
        expect(() => portfolios.detail(owner, 'mobile')).toThrow('no portfolio');
        expect(() => portfolios.unassignProject(admin, 'default', 'alpha')).toThrow('default portfolio');

        // setProjects replaces membership for a custom portfolio.
        portfolios.setProjects(admin, 'mobile', ['alpha', 'beta']);
        expect(portfolios.detail(admin, 'mobile').projects.map((p) => p.name)).toEqual(['alpha', 'beta']);
        portfolios.setProjects(admin, 'mobile', ['beta']);
        expect(portfolios.detail(admin, 'mobile').projects.map((p) => p.name)).toEqual(['beta']);
        expect(repo.portfolios.projectPortfolio('alpha')).toBe('default');
        expect(() => portfolios.assignProject(admin, 'mobile', 'ghost')).toThrow('no project');

        const updated = portfolios.update(admin, 'mobile', {
            name: 'Phones',
            description: 'Updated',
            missionTitle: 'New mission',
            missionBody: 'New body',
        });
        expect(updated).toMatchObject({ name: 'Phones', description: 'Updated' });
        expect(goals.mission('mobile')).toMatchObject({ title: 'New mission', body: 'New body' });
        expect(() => portfolios.update(owner, 'mobile', { name: 'Nope' })).toThrow('only an instance admin');

        expect(() => portfolios.remove(admin, 'default')).toThrow('default portfolio cannot be deleted');
        expect(() => portfolios.remove(admin, 'mobile')).toThrow('still has projects');
        portfolios.setProjects(admin, 'mobile', []);
        expect(portfolios.remove(admin, 'mobile')).toBe(true);
        expect(() => portfolios.require('mobile')).toThrow('no portfolio');
        expect(goals.mission('mobile')).toBeNull();
    });

    test('combined overview, org chart, budget spend, goal tree, issues board and visibility', () => {
        const mobile = services.portfolios.create(admin, { name: 'Mobile', missionTitle: 'Mobile mission' });
        services.portfolios.setProjects(admin, mobile.id, ['alpha', 'beta']);
        const mission = services.goals.mission(mobile.id);
        const alphaGoal = services.goals.create({ project: 'alpha', title: 'Alpha goal', ownerAgent: 'builder' });
        expect(alphaGoal.parentId).toBe(mission?.id ?? -1);

        const issueA = services.issue.create({
            project: 'alpha',
            title: 'Alpha todo',
            assignee: 'builder',
            goalId: alphaGoal.id,
        });
        services.issue.create({ project: 'alpha', title: 'Alpha done', status: 'done' });
        const issueB = services.issue.create({
            project: 'beta',
            title: 'Beta blocked',
            status: 'blocked',
            assignee: 'reviewer',
        });
        services.issue.create({ project: 'gamma', title: 'Gamma private' });
        services.issue.update('alpha', issueA.key, { status: 'in_progress' });

        repo.agents.upsert('alpha', {
            name: 'builder',
            role: 'builder',
            runner: 'mock',
            model: 'm1',
            skills: [],
            manager: null,
            timeoutMin: 10,
            heartbeatMin: 0,
            wakeTriggers: [],
            instructions: '',
            source: 'file',
        });
        repo.agents.upsert('beta', {
            name: 'reviewer',
            role: 'verifier',
            runner: 'mock',
            model: 'm2',
            skills: [],
            manager: 'builder',
            timeoutMin: 10,
            heartbeatMin: 5,
            wakeTriggers: [],
            instructions: '',
            source: 'file',
        });
        repo.agents.upsert('gamma', {
            name: 'hidden-agent',
            role: 'builder',
            runner: 'mock',
            model: '',
            skills: [],
            manager: null,
            timeoutMin: 10,
            heartbeatMin: 0,
            wakeTriggers: [],
            instructions: '',
            source: 'file',
        });

        const activeRun = repo.run.create({
            project: 'alpha',
            task: issueA.key,
            state: 'building',
            step: 'building',
        });
        repo.run.create({ project: 'beta', task: issueB.key, state: 'merged', step: 'merged' });
        repo.activity.create({ project: 'alpha', kind: 'note', message: 'Alpha note' });

        const month = new Date().toISOString().slice(0, 7);
        const cost = (project: string, costUsd: number, day: string) =>
            repo.cost.insertHistory({
                ts: `${month}-${day}T10:00:00+00:00`,
                project,
                task: 'T-1',
                agent: 'builder',
                runner: 'mock',
                model: 'm1',
                inputTokens: 10,
                outputTokens: 5,
                cacheTokens: 0,
                costUsd,
            });
        cost('alpha', 4, '05');
        cost('beta', 2, '05');
        cost('gamma', 9, '05');
        // A previous month should not count in this month's overview costs.
        repo.cost.insertHistory({
            ts: '2020-01-05T10:00:00+00:00',
            project: 'alpha',
            task: 'T-1',
            agent: 'builder',
            runner: 'mock',
            model: 'm1',
            costUsd: 100,
        });

        const budget = services.budget.set({ scope: 'portfolio', target: 'Mobile', monthlyCapUsd: 10 }, admin.id);
        expect(budget.target).toBe('mobile');
        const status = services.budget.status().find((item) => item.id === budget.id);
        expect(status).toMatchObject({ target: 'mobile', spendUsd: 6, capUsd: 10, state: 'ok' });

        const detail = services.portfolios.detail(admin, mobile.id);
        expect(detail.projects.map((p) => p.name)).toEqual(['alpha', 'beta']);
        expect(detail.counts).toMatchObject({ total: 3, open: 2, inProgress: 1, blocked: 1, done: 1 });
        expect(detail.counts.statuses.in_progress).toBe(1);
        expect(detail.missionGoal?.title).toBe('Mobile mission');
        expect(detail.goalTree[0]?.progress).toEqual({ done: 0, total: 1, percent: 0 });
        expect(detail.budgetStatus).toMatchObject({ target: 'mobile', spendUsd: 6, capUsd: 10 });
        expect(detail.orgChart.map((agent) => `${agent.project}/${agent.name}`)).toEqual([
            'alpha/builder',
            'beta/reviewer',
        ]);
        expect(detail.orgChart.find((agent) => agent.name === 'builder')).toMatchObject({
            currentTask: issueA.key,
            running: true,
            assignedOpenIssues: 1,
            manager: null,
        });
        expect(detail.orgChart.find((agent) => agent.name === 'reviewer')).toMatchObject({
            manager: 'builder',
            assignedOpenIssues: 1,
            paused: false,
            running: false,
        });
        expect(detail.activeRuns.map((run) => run.id)).toEqual([activeRun.id]);
        expect(detail.recentRuns).toHaveLength(1);
        expect(detail.activity.map((item) => item.message)).toEqual(['Alpha note']);
        expect(detail.costs).toMatchObject({ period: month, spendUsd: 6, runs: 2 });
        expect(detail.problems.map((problem) => problem.id)).toEqual(['alpha:fake', 'beta:fake']);

        // Visibility: the owner only sees alpha's slice of the portfolio.
        const ownerDetail = services.portfolios.detail(owner, mobile.id);
        expect(ownerDetail.projects.map((p) => p.name)).toEqual(['alpha']);
        expect(ownerDetail.counts.total).toBe(2);
        expect(ownerDetail.orgChart.map((agent) => agent.name)).toEqual(['builder']);
        expect(ownerDetail.problems.map((problem) => problem.id)).toEqual(['alpha:fake']);
        expect(ownerDetail.costs.spendUsd).toBe(4);
        expect(ownerDetail.budgetStatus?.spendUsd).toBe(6);

        const board = services.portfolios.board(admin, mobile.id);
        expect(board.issues.map((issue) => `${issue.project}/${issue.key}`).sort()).toEqual(
            ['alpha/T-1', 'alpha/T-2', 'beta/T-1'].sort()
        );
        expect(board.issues.every((issue) => issue.project !== 'gamma')).toBe(true);
        const filteredBoard = services.portfolios.board(admin, mobile.id, { project: 'alpha', status: 'done' });
        expect(filteredBoard.issues.map((issue) => issue.title)).toEqual(['Alpha done']);
        expect(services.portfolios.board(admin, mobile.id, { limit: 1 }).issues).toHaveLength(1);
        expect(services.portfolios.board(owner, mobile.id).issues.every((issue) => issue.project === 'alpha')).toBe(
            true
        );
        expect(() => services.portfolios.board(admin, mobile.id, { project: 'gamma' })).toThrow('no project');

        // Linking an alpha issue to the default portfolio mission is rejected.
        const defaultMission = services.goals.create({ title: 'Default mission' });
        expect(() => services.goals.linkIssue('alpha', issueA.key, defaultMission.id)).toThrow('belongs to portfolio');
        expect(() => services.issue.update('alpha', issueA.key, { goalId: defaultMission.id })).toThrow(
            'belongs to portfolio'
        );
        expect(services.issue.update('alpha', issueA.key, { goalId: mission?.id ?? 0 }).goalId).toBe(mission?.id ?? -1);
    });
});
