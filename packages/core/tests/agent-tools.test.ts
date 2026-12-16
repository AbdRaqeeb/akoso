import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Database, openDb } from '@akoso/db';
import { isAppError } from '@akoso/shared';
import { newAgentTools, newIssueServiceFromDb, newRunRepository } from '../src';

let root: string;
let db: Database;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-agent-tools-'));
    db = openDb(join(root, 'a.db'));
    const now = new Date().toISOString();
    db.run('INSERT INTO projects (name, path, created_at, updated_at) VALUES (?, ?, ?, ?)', ['demo', root, now, now]);
    newIssueServiceFromDb({ DB: db }).create({
        project: 'demo',
        key: 'T-1',
        title: 'Current task',
        assignee: 'alice',
    });
    newIssueServiceFromDb({ DB: db }).create({ project: 'demo', key: 'T-2', title: 'Other task' });
});

afterEach(() => {
    db.close(true);
    rmSync(root, { recursive: true, force: true });
});

function context(overrides: Record<string, string | undefined> = {}) {
    const issues = newIssueServiceFromDb({ DB: db });
    const run = newRunRepository({ DB: db }).create({
        project: 'demo',
        task: 'T-1',
        state: 'building',
        step: 'builder',
        artifactDir: join(root, 'run'),
    });
    const env: Record<string, string | undefined> = {
        AKOSO_PROJECT: 'demo',
        AKOSO_TASK: 'T-1',
        AKOSO_RUN_ID: String(run.id),
        AKOSO_AGENT: 'builder',
        ...overrides,
    };
    return { run, env, issues, tools: newAgentTools({ DB: db, env }) };
}

describe('agent tools', () => {
    test('missing or mismatched run context is a clear error', () => {
        const issues = newIssueServiceFromDb({ DB: db });
        const { env } = context();
        const missingTask = { ...env };
        delete missingTask.AKOSO_TASK;
        expect(() => newAgentTools({ DB: db, env: missingTask }).comment('hi')).toThrow(/AKOSO_TASK/);
        expect(() => newAgentTools({ DB: db, env: {} }).comment('hi')).toThrow(/AKOSO_PROJECT/);
        expect(() => newAgentTools({ DB: db, env: { ...env, AKOSO_RUN_ID: '999' } }).context()).toThrow(/no run 999/);
        expect(() => newAgentTools({ DB: db, env: { ...env, AKOSO_RUN_ID: 'nope' } }).context()).toThrow(
            /positive integer/
        );
        expect(() => newAgentTools({ DB: db, env: { ...env, AKOSO_TASK: 'T-9' } }).block('T-2')).toThrow(
            /belongs to demo\/T-1/
        );
        expect(() => newAgentTools({ DB: db, env: { ...env, AKOSO_PROJECT: 'other' } }).block('T-2')).toThrow(
            /belongs to demo\/T-1/
        );
        expect(issues.list({ project: 'demo' })).toHaveLength(2);
        expect(() => newAgentTools({ DB: db, env }).newIssue({ title: '   ' })).toThrow(/needs a title/);
    });

    test('newIssue files a follow-up with agent attribution, labels, body and blockers', () => {
        const { tools, env } = context();
        const created = tools.newIssue({
            title: 'Add a login test',
            body: 'Cover the failure path.',
            labels: ['test', 'auth'],
            blocks: ['T-1'],
        });
        expect(created).toMatchObject({
            project: 'demo',
            key: 'T-3',
            title: 'Add a login test',
            body: 'Cover the failure path.',
            status: 'todo',
            source: 'agent',
            createdBy: 'builder',
            labels: ['auth', 'test'],
            blockedBy: ['T-1'],
        });
        expect(created.sourceRef).toBe(`run:${env.AKOSO_RUN_ID}`);
    });

    test('comment uses the agent author, run id and falls back to the assignee', () => {
        const firstCtx = context({ AKOSO_AGENT: undefined });
        const first = firstCtx.tools.comment('Trying the API first.');
        expect(first).toMatchObject({
            author: 'alice',
            authorKind: 'agent',
            body: 'Trying the API first.',
        });
        expect(first.runId).toBe(firstCtx.run.id);
        const secondCtx = context();
        const second = secondCtx.tools.comment('Done with that.');
        expect(second.author).toBe('builder');
        expect(second.runId).toBe(secondCtx.run.id);
        expect(
            newIssueServiceFromDb({ DB: db })
                .comments('demo', 'T-1')
                .map((c) => c.body)
        ).toContain('Done with that.');
        expect(() => secondCtx.tools.comment('   ')).toThrow(/needs text/);
    });

    test('block marks the current task blocked by another issue', () => {
        const { tools, issues } = context();
        const updated = tools.block('T-2');
        expect(updated.key).toBe('T-1');
        expect(updated.blockedBy).toEqual(['T-2']);
        expect(issues.require('demo', 'T-1').blockedBy).toEqual(['T-2']);
        expect(() => tools.block('T-1')).toThrow(/itself/);
        expect(() => tools.block('T-404')).toThrow(/no issue T-404/);
    });

    test('ask comments, stores the question and pauses the run as waiting', () => {
        const { tools, issues, env } = context();
        const before = Number(env.AKOSO_RUN_ID);
        const result = tools.ask('Should the new field be required?');
        expect(result.comment).toMatchObject({
            author: 'builder',
            authorKind: 'agent',
            body: 'Should the new field be required?',
            runId: before,
        });
        expect(result.run).toMatchObject({
            id: before,
            state: 'waiting',
            step: 'question',
            data: { question: 'Should the new field be required?' },
        });
        expect(typeof result.run.data.question_at).toBe('string');
        expect(issues.require('demo', 'T-1').status).toBe('in_review');
        expect(issues.comments('demo', 'T-1').map((c) => c.body)).toContain('Should the new field be required?');
        const activity = db.query('SELECT kind, actor FROM activity WHERE kind = ?').all('run.waiting');
        expect(activity).toEqual([{ kind: 'run.waiting', actor: 'builder' }]);
    });

    test('errors carry app codes so the CLI and MCP can show plain messages', () => {
        try {
            newAgentTools({ DB: db, env: {} }).comment('hi');
            throw new Error('expected an error');
        } catch (error) {
            expect(isAppError(error, 'agent/no-context')).toBe(true);
        }
    });
});
