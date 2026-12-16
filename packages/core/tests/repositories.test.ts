import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Database, openDb } from '@akoso/db';
import { isAppError, nowIso } from '@akoso/shared';
import { createRepositories, createServices, newIssueServiceFromDb } from '../src';

let dir: string;
let db: Database;

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'akoso-repos-'));
    db = openDb(join(dir, 'test.db'));
    const now = nowIso();
    db.run("INSERT INTO projects (name, path, created_at, updated_at) VALUES ('p', '/p', ?, ?)", [now, now]);
});
afterEach(() => {
    db.close(true);
    rmSync(dir, { recursive: true, force: true });
});

describe('repositories and services', () => {
    test('createRepositories builds every table group; activity and comments persist', () => {
        const repo = createRepositories(db);
        expect(Object.keys(repo).sort()).toEqual([
            'access',
            'activity',
            'agentSessions',
            'agents',
            'approvals',
            'budgets',
            'chat',
            'comment',
            'configHistory',
            'cost',
            'goals',
            'issue',
            'portfolios',
            'preview',
            'routines',
            'run',
            'search',
            'secrets',
        ]);
        const activity = repo.activity.create({ project: 'p', task: 'T-1', kind: 'note', message: 'hello' });
        expect(activity).toMatchObject({ project: 'p', task: 'T-1', kind: 'note', message: 'hello' });
        expect(repo.activity.list({ project: 'p' })).toHaveLength(1);

        const services = createServices(repo, {});
        expect(Object.keys(services).sort()).toEqual([
            'access',
            'agentSessions',
            'agents',
            'approvals',
            'budget',
            'configHistory',
            'cost',
            'goals',
            'issue',
            'org',
            'plan',
            'portfolios',
            'routines',
            'run',
            'search',
            'secrets',
            'sessions',
            'skills',
        ]);
        const issue = services.issue.create({ project: 'p', title: 'Task' });
        const comment = services.issue.comment('p', issue.key, { author: 'me', body: 'Looks good' });
        expect(comment.body).toBe('Looks good');
        expect(services.issue.comments('p', issue.key)[0]?.body).toBe('Looks good');
    });

    test('issue errors carry codes', () => {
        const issues = newIssueServiceFromDb({ DB: db });
        const issue = issues.create({ project: 'p', title: 'Task' });
        try {
            issues.require('p', 'T-404');
            throw new Error('expected require to fail');
        } catch (error) {
            expect(isAppError(error, 'issue/not-found')).toBe(true);
        }
        try {
            issues.create({ project: 'p', key: issue.key, title: 'Duplicate' });
            throw new Error('expected create to fail');
        } catch (error) {
            expect(isAppError(error, 'issue/conflict')).toBe(true);
        }
        try {
            issues.comment('p', issue.key, { author: 'me', body: ' ' });
            throw new Error('expected comment to fail');
        } catch (error) {
            expect(isAppError(error, 'issue/invalid')).toBe(true);
        }
    });
});
