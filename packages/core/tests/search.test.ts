import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Database, openDb } from '@akoso/db';
import { nowIso } from '@akoso/shared';
import { type AccessUser, buildFtsQuery, createRepositories, createServices, type Services } from '../src';

let dir: string;
let db: Database;
let services: Services;
let repo: ReturnType<typeof createRepositories>;
let admin: AccessUser;
let member: AccessUser;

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
    instructions: string,
    skills: string[] = []
): void {
    repo.agents.upsert(project, {
        name,
        role,
        runner: 'mock',
        model: 'm1',
        skills,
        manager,
        timeoutMin: 10,
        heartbeatMin: 0,
        wakeTriggers: [],
        instructions,
        source: 'file',
    });
}

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'akoso-search-'));
    db = openDb(join(dir, 'test.db'));
    addProject('alpha');
    addProject('beta');
    repo = createRepositories(db);
    services = createServices(repo, { db });
    admin = addUser('ada', 'admin');
    member = addUser('mia', null);
    repo.access.addMember({ project: 'alpha', userId: member.id, role: 'member', addedBy: admin.id });
});

afterEach(() => {
    db.close(true);
    rmSync(dir, { recursive: true, force: true });
});

describe('search service (FTS5)', () => {
    test('sanitizes queries into safe prefix terms', () => {
        expect(buildFtsQuery('')).toBe('');
        expect(buildFtsQuery('   !!!   ')).toBe('');
        expect(buildFtsQuery('Login bug')).toBe('"login"* AND "bug"*');
        expect(buildFtsQuery('login login')).toBe('"login"*');
        expect(buildFtsQuery('T-1')).toBe('"t"* AND "1"*');
        expect(buildFtsQuery('redirect/oauth:')).toBe('"redirect"* AND "oauth"*');
    });

    test('finds, updates, deletes and keeps FTS in sync for all four kinds', () => {
        const issue = repo.issue.create({
            project: 'alpha',
            key: 'T-1',
            title: 'Fix login redirect',
            body: 'OAuth callback loop',
            acceptance: ['No redirect loop'],
            labels: ['auth', 'urgent'],
        });
        const comment = repo.comment.create(issue.id, {
            author: 'alice',
            body: 'Please check the Safari regression',
        });
        const run = repo.run.create({
            project: 'alpha',
            task: 'T-1',
            issueId: issue.id,
            state: 'building',
            data: { title: 'Deploy staging', summary: 'Ready to ship after checks', error: 'gateway timeout' },
        });
        upsertAgent('alpha', 'builder', 'builder', 'lead', 'Use pnpm only for scripts', ['testing']);

        const found = services.search.search('login', { projects: ['alpha'] });
        expect(found.issues).toHaveLength(1);
        expect(found.issues[0]).toMatchObject({
            kind: 'issues',
            id: issue.id,
            project: 'alpha',
            issueKey: 'T-1',
            title: 'Fix login redirect',
            status: 'todo',
        });
        expect(found.issues[0]?.snippet).toContain('[login]');
        expect(services.search.search('oauth', { projects: ['alpha'] }).issues).toHaveLength(1);
        expect(services.search.search('urgent', { projects: ['alpha'] }).issues).toHaveLength(1);
        expect(services.search.search('T-1', { projects: ['alpha'] }).issues).toHaveLength(1);

        const commentHit = services.search.search('safari', { projects: ['alpha'] }).comments[0];
        expect(commentHit).toMatchObject({
            kind: 'comments',
            id: comment.id,
            commentId: comment.id,
            project: 'alpha',
            issueKey: 'T-1',
            title: 'Fix login redirect',
            author: 'alice',
        });
        expect(commentHit?.snippet).toContain('Safari');
        expect(services.search.search('alice', { projects: ['alpha'] }).comments).toHaveLength(1);

        const runHit = services.search.search('staging', { projects: ['alpha'] }).runs[0];
        expect(runHit).toMatchObject({
            kind: 'runs',
            id: run.id,
            runId: run.id,
            project: 'alpha',
            task: 'T-1',
            title: 'Deploy staging',
            status: 'building',
        });
        expect(runHit?.snippet).toBe('Ready to ship after checks');
        expect(runHit?.snippet).not.toContain('{"');
        expect(services.search.search('gateway', { projects: ['alpha'] }).runs).toHaveLength(1);

        const agentHit = services.search.search('pnpm', { projects: ['alpha'] }).agents[0];
        expect(agentHit).toMatchObject({
            kind: 'agents',
            project: 'alpha',
            agentName: 'builder',
            role: 'builder',
            runner: 'mock',
            model: 'm1',
        });
        expect(services.search.search('lead', { projects: ['alpha'] }).agents).toHaveLength(1);
        expect(services.search.search('testing', { projects: ['alpha'] }).agents).toHaveLength(1);

        // Issue update refreshes all columns; labels add/remove stays in sync.
        repo.issue.update('alpha', 'T-1', { title: 'Repair signup', body: 'Password reset flow', labels: ['ui'] });
        expect(services.search.search('login', { projects: ['alpha'] }).issues).toHaveLength(0);
        expect(services.search.search('repair', { projects: ['alpha'] }).issues).toHaveLength(1);
        expect(services.search.search('urgent', { projects: ['alpha'] }).issues).toHaveLength(0);
        expect(services.search.search('ui', { projects: ['alpha'] }).issues).toHaveLength(1);
        // Comment FTS follows the issue title/key.
        expect(services.search.search('signup', { projects: ['alpha'] }).comments).toHaveLength(1);

        // Run update drops old tokens, keeps new ones.
        repo.run.update(run.id, { data: { title: 'Deploy production', error: 'none' } });
        expect(services.search.search('staging', { projects: ['alpha'] }).runs).toHaveLength(0);
        expect(services.search.search('production', { projects: ['alpha'] }).runs).toHaveLength(1);

        // Comment update and delete.
        db.run('UPDATE comments SET body = ? WHERE id = ?', ['Keyboard shortcut review', comment.id]);
        expect(services.search.search('safari', { projects: ['alpha'] }).comments).toHaveLength(0);
        expect(services.search.search('keyboard', { projects: ['alpha'] }).comments).toHaveLength(1);
        db.run('DELETE FROM comments WHERE id = ?', [comment.id]);
        expect(services.search.search('keyboard', { projects: ['alpha'] }).comments).toHaveLength(0);

        // Agent upsert update and sync removal.
        upsertAgent('alpha', 'builder', 'reviewer', null, 'Prefer bun test', []);
        expect(services.search.search('pnpm', { projects: ['alpha'] }).agents).toHaveLength(0);
        expect(services.search.search('reviewer', { projects: ['alpha'] }).agents).toHaveLength(1);
        repo.agents.sync('alpha', []);
        expect(services.search.search('reviewer', { projects: ['alpha'] }).agents).toHaveLength(0);

        // Issue delete removes issue + comment rows from FTS.
        repo.comment.create(issue.id, { author: 'bob', body: 'obsolete note' });
        repo.issue.delete('alpha', 'T-1');
        expect(services.search.search('repair', { projects: ['alpha'] }).issues).toHaveLength(0);
        expect(services.search.search('obsolete', { projects: ['alpha'] }).comments).toHaveLength(0);
        db.run('DELETE FROM runs WHERE id = ?', [run.id]);
        expect(services.search.search('production', { projects: ['alpha'] }).runs).toHaveLength(0);
    });

    test('run search returns readable titles, falls back to issue title then task, and leaves snippet empty without a summary', () => {
        const issue = repo.issue.create({
            project: 'alpha',
            key: 'T-2',
            title: 'Readable issue title',
        });
        repo.run.create({
            project: 'alpha',
            task: 'T-2',
            issueId: issue.id,
            state: 'building',
            data: { summary: 'Readable summary from the run' },
        });
        const withIssue = services.search.search('readable summary', { projects: ['alpha'] }).runs[0];
        expect(withIssue).toMatchObject({
            title: 'Readable issue title',
            task: 'T-2',
            snippet: 'Readable summary from the run',
            status: 'building',
        });
        expect(withIssue?.snippet).not.toContain('{"');

        repo.run.create({
            project: 'alpha',
            task: 'T-3',
            state: 'queued',
            data: { title: 'Run data title', error: 'jsonlike text' },
        });
        const withDataTitle = services.search.search('jsonlike', { projects: ['alpha'] }).runs[0];
        expect(withDataTitle).toMatchObject({ title: 'Run data title', task: 'T-3', snippet: '' });

        repo.run.create({
            project: 'alpha',
            task: 'T-4',
            state: 'queued',
            data: {},
        });
        const fallbackTask = services.search.search('T-4', { projects: ['alpha'] }).runs[0];
        expect(fallbackTask).toMatchObject({ title: 'T-4', task: 'T-4', snippet: '' });
        expect(fallbackTask?.snippet).not.toContain('{"');
    });

    test('filters by visible projects, kinds and limit; special characters never throw', () => {
        repo.issue.create({ project: 'alpha', key: 'T-1', title: 'Needle in alpha' });
        repo.issue.create({ project: 'beta', key: 'T-1', title: 'Needle in beta' });
        for (let i = 0; i < 4; i++) {
            repo.issue.create({ project: 'alpha', key: `T-${i + 10}`, title: `Needle batch ${i}` });
        }
        repo.run.create({ project: 'alpha', task: 'T-1', state: 'queued', data: { title: 'Needle run' } });
        upsertAgent('alpha', 'needle-agent', 'builder', null, 'Needle instructions');

        const adminHits = services.search.search('needle', { projects: ['alpha', 'beta'] });
        expect(adminHits.issues).toHaveLength(5);
        expect(adminHits.runs).toHaveLength(1);
        expect(adminHits.agents).toHaveLength(1);

        // Member can only see alpha, never beta.
        const visible = services.access.visibleProjects(member);
        expect(visible).toEqual(['alpha']);
        const memberHits = services.search.search('beta', { projects: visible });
        expect(memberHits.issues).toEqual([]);

        const limited = services.search.search('needle', { projects: ['alpha'], limit: 2 });
        expect(limited.issues).toHaveLength(2);
        const onlyRuns = services.search.search('needle', {
            projects: ['alpha'],
            kinds: ['runs'],
        });
        expect(onlyRuns.issues).toEqual([]);
        expect(onlyRuns.runs).toHaveLength(1);
        expect(onlyRuns.agents).toEqual([]);

        expect(services.search.search('', { projects: ['alpha'] })).toEqual({
            issues: [],
            runs: [],
            comments: [],
            agents: [],
        });
        expect(services.search.search('"*^() OR AND', { projects: ['alpha'] })).toEqual({
            issues: [],
            runs: [],
            comments: [],
            agents: [],
        });
        expect(() => services.search.search('needle*', { projects: [] })).not.toThrow();
        expect(services.search.search('needle', { projects: [] }).issues).toEqual([]);
    });
});
