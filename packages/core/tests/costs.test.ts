import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Database, openDb } from '@akoso/db';
import { nowIso } from '@akoso/shared';
import { createRepositories, createServices, newCostService } from '../src';

let dir: string;
let db: Database;

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'akoso-costs-'));
    db = openDb(join(dir, 'test.db'));
    const now = nowIso();
    for (const name of ['p1', 'p2']) {
        db.run('INSERT INTO projects (name, path, created_at, updated_at) VALUES (?, ?, ?, ?)', [
            name,
            `/tmp/${name}`,
            now,
            now,
        ]);
    }
});
afterEach(() => {
    db.close(true);
    rmSync(dir, { recursive: true, force: true });
});

function seed() {
    const repo = createRepositories(db);
    const run1 = repo.run.create({ project: 'p1', task: 'T-1', state: 'merged' });
    const run2 = repo.run.create({ project: 'p1', task: 'T-2', state: 'merged' });
    repo.cost.insertHistory({
        ts: '2026-01-15T00:00:00+00:00',
        project: 'p1',
        task: 'T-1',
        runId: run1.id,
        agent: 'builder',
        runner: 'mock',
        model: 'm1',
        inputTokens: 100,
        outputTokens: 50,
        cacheTokens: 10,
        costUsd: 1.5,
    });
    repo.cost.insertHistory({
        ts: '2026-01-31T23:59:59+00:00',
        project: 'p1',
        task: 'T-1',
        runId: run1.id,
        agent: 'verifier',
        runner: 'mock',
        model: 'm2',
        inputTokens: 20,
        outputTokens: 10,
        cacheTokens: 0,
        costUsd: 0.5,
    });
    repo.cost.insertHistory({
        ts: '2026-02-01T00:00:00+00:00',
        project: 'p1',
        task: 'T-2',
        runId: run2.id,
        agent: 'builder',
        runner: 'claude',
        model: 'c1',
        inputTokens: 200,
        outputTokens: 100,
        cacheTokens: 50,
        costUsd: 2,
    });
    repo.cost.insertHistory({
        ts: '2026-02-10T12:00:00+00:00',
        project: 'p2',
        task: 'T-1',
        inputTokens: 10,
        outputTokens: 20,
        cacheTokens: 30,
        costUsd: 3,
    });
    return repo;
}

describe('cost repository and service', () => {
    test('totals, grouped buckets and monthly series include tokens and distinct runs', () => {
        const repo = seed();
        const service = newCostService(repo);
        expect(service.totals()).toEqual({
            costUsd: 7,
            tokensIn: 330,
            tokensOut: 180,
            tokensCached: 90,
            tokensTotal: 600,
            runs: 3,
        });

        const agents = service.by('agent');
        expect(agents.map((b) => [b.key, b.costUsd, b.runs])).toEqual([
            ['builder', 3.5, 2],
            ['unattributed', 3, 1],
            ['verifier', 0.5, 1],
        ]);
        expect(agents.find((b) => b.key === 'builder')).toMatchObject({
            label: 'builder',
            tokensIn: 300,
            tokensOut: 150,
            tokensCached: 60,
            tokensTotal: 510,
        });

        const issues = service.by('issue');
        expect(issues.map((b) => [b.key, b.label, b.costUsd])).toEqual([
            ['p2:T-1', 'p2 · T-1', 3],
            ['p1:T-1', 'p1 · T-1', 2],
            ['p1:T-2', 'p1 · T-2', 2],
        ]);
        expect(service.by('project').map((b) => [b.key, b.costUsd])).toEqual([
            ['p1', 4],
            ['p2', 3],
        ]);
        expect(service.by('model').map((b) => [b.key, b.costUsd])).toEqual([
            ['unknown/default', 3],
            ['claude/c1', 2],
            ['mock/m1', 1.5],
            ['mock/m2', 0.5],
        ]);

        const monthly = service.monthly();
        expect(monthly).toEqual([
            {
                month: '2026-01',
                costUsd: 2,
                tokensIn: 120,
                tokensOut: 60,
                tokensCached: 10,
                tokensTotal: 190,
                runs: 1,
            },
            {
                month: '2026-02',
                costUsd: 5,
                tokensIn: 210,
                tokensOut: 120,
                tokensCached: 80,
                tokensTotal: 410,
                runs: 2,
            },
        ]);
        expect(service.report({ projects: ['p1'] }, 'project')).toMatchObject({
            totals: { costUsd: 4, runs: 2 },
            buckets: [{ key: 'p1' }],
            monthly: [
                { month: '2026-01', costUsd: 2 },
                { month: '2026-02', costUsd: 2 },
            ],
        });
    });

    test('filters by project, inclusive date bounds, empty visible list and issue lookup', () => {
        const repo = seed();
        const service = newCostService(repo);
        expect(service.totals({ project: 'p2' }).costUsd).toBe(3);
        expect(service.totals({ projects: ['p1', 'p2'] }).costUsd).toBe(7);
        expect(service.totals({ projects: [] })).toEqual({
            costUsd: 0,
            tokensIn: 0,
            tokensOut: 0,
            tokensCached: 0,
            tokensTotal: 0,
            runs: 0,
        });
        expect(service.by('agent', { projects: [] })).toEqual([]);
        expect(service.monthly({ projects: [] })).toEqual([]);
        expect(service.totals({ projects: ['ghost'] }).costUsd).toBe(0);

        expect(service.totals({ project: 'p1', from: '2026-02-01' }).costUsd).toBe(2);
        expect(service.totals({ project: 'p1', to: '2026-01-31' }).costUsd).toBe(2);
        expect(service.totals({ project: 'p1', from: '2026-01-31', to: '2026-01-31' }).costUsd).toBe(0.5);
        expect(service.monthly({ project: 'p1', from: '2026-02-01', to: '2026-02-28' })).toHaveLength(1);

        expect(service.issue('p1', 'T-1')).toMatchObject({
            costUsd: 2,
            tokensIn: 120,
            tokensOut: 60,
            tokensCached: 10,
            runs: 1,
        });
        expect(service.issue('p1', 'T-404').costUsd).toBe(0);
        expect(service.issue('p1', 'T-1', { from: '2026-02-01' }).costUsd).toBe(0);

        const services = createServices(repo, {});
        expect(services.cost.totals({ project: 'p2' }).costUsd).toBe(3);
    });
});
