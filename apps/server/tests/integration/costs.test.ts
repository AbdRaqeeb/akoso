import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { nowIso } from '@akoso/shared';
import { newTestServer, TEST_ADMIN } from '../utils/server';

let server: Awaited<ReturnType<typeof newTestServer>>;

function addProject(name: string): void {
    const now = nowIso();
    server.db.run('INSERT INTO projects (name, path, created_at, updated_at) VALUES (?, ?, ?, ?)', [
        name,
        server.dir,
        now,
        now,
    ]);
}

function seed(): void {
    const run1 = server.repo.run.create({ project: 'alpha', task: 'T-1', state: 'merged' });
    const run2 = server.repo.run.create({ project: 'alpha', task: 'T-2', state: 'merged' });
    server.repo.cost.insertHistory({
        ts: '2026-01-10T10:00:00+00:00',
        project: 'alpha',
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
    server.repo.cost.insertHistory({
        ts: '2026-01-20T10:00:00+00:00',
        project: 'alpha',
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
    server.repo.cost.insertHistory({
        ts: '2026-02-05T10:00:00+00:00',
        project: 'alpha',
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
    server.repo.cost.insertHistory({
        ts: '2026-02-15T10:00:00+00:00',
        project: 'beta',
        task: 'T-1',
        agent: 'builder',
        runner: 'mock',
        model: 'm1',
        inputTokens: 30,
        outputTokens: 20,
        cacheTokens: 10,
        costUsd: 3,
    });
}

beforeEach(async () => {
    server = await newTestServer();
    addProject('alpha');
    addProject('beta');
    seed();
});
afterEach(() => {
    server.close();
    rmSync(server.dir, { recursive: true, force: true });
});

describe('costs API', () => {
    test('returns totals, grouped buckets and monthly series with filters', async () => {
        const all = await server.call('GET', '/api/costs');
        expect(all.status).toBe(200);
        expect(all.body.data.totals).toEqual({
            costUsd: 7,
            tokensIn: 350,
            tokensOut: 180,
            tokensCached: 70,
            tokensTotal: 600,
            runs: 3,
        });
        expect(all.body.data.buckets.map((b: { key: string }) => b.key)).toEqual(['builder', 'verifier']);
        expect(all.body.data.buckets[0]).toMatchObject({ key: 'builder', costUsd: 6.5, runs: 3 });
        expect(all.body.data.monthly).toEqual([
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
                tokensIn: 230,
                tokensOut: 120,
                tokensCached: 60,
                tokensTotal: 410,
                runs: 2,
            },
        ]);

        const alpha = await server.call('GET', '/api/costs?project=alpha');
        expect(alpha.status).toBe(200);
        expect(alpha.body.data.totals).toMatchObject({ costUsd: 4, runs: 2 });

        const issues = await server.call('GET', '/api/costs?project=alpha&by=issue');
        expect(issues.body.data.buckets.map((b: { key: string; label: string }) => [b.key, b.label])).toEqual([
            ['alpha:T-1', 'alpha · T-1'],
            ['alpha:T-2', 'alpha · T-2'],
        ]);

        const models = await server.call('GET', '/api/costs?project=alpha&by=model');
        expect(models.body.data.buckets.map((b: { key: string }) => b.key)).toEqual([
            'claude/c1',
            'mock/m1',
            'mock/m2',
        ]);

        const projects = await server.call('GET', '/api/costs?by=project');
        expect(projects.body.data.buckets.map((b: { key: string; costUsd: number }) => [b.key, b.costUsd])).toEqual([
            ['alpha', 4],
            ['beta', 3],
        ]);

        const months = await server.call('GET', '/api/costs?by=month');
        expect(months.body.data.buckets.map((b: { key: string }) => b.key)).toEqual(['2026-01', '2026-02']);

        const feb = await server.call('GET', '/api/costs?project=alpha&from=2026-02-01&to=2026-02-28');
        expect(feb.status).toBe(200);
        expect(feb.body.data.totals).toMatchObject({ costUsd: 2, runs: 1 });
        expect(feb.body.data.monthly.map((m: { month: string }) => m.month)).toEqual(['2026-02']);

        const day = await server.call('GET', '/api/costs?project=alpha&from=2026-01-20&to=2026-01-20');
        expect(day.body.data.totals).toMatchObject({ costUsd: 0.5, runs: 1 });

        const none = await server.call('GET', '/api/costs?project=alpha&from=2027-01-01');
        expect(none.status).toBe(200);
        expect(none.body.data.totals).toEqual({
            costUsd: 0,
            tokensIn: 0,
            tokensOut: 0,
            tokensCached: 0,
            tokensTotal: 0,
            runs: 0,
        });
        expect(none.body.data.buckets).toEqual([]);
        expect(none.body.data.monthly).toEqual([]);
    });

    test('checks project view access, filters lists to visible projects and rejects bad params', async () => {
        const admin = server.authAdmin.users().find((u) => u.email === TEST_ADMIN.email);
        const adminId = admin?.id ?? '';
        const viewer = await server.createUser({
            name: 'Bea',
            email: 'bea-costs@example.com',
            project: { name: 'beta', role: 'viewer' },
        });
        const outsider = await server.createUser({ name: 'Lou', email: 'lou-costs@example.com' });
        const call = (cookie: string, path: string) => server.call('GET', path, undefined, { headers: { cookie } });

        expect((await call(viewer.cookie, '/api/costs?project=alpha')).status).toBe(404);
        const own = await call(viewer.cookie, '/api/costs?project=beta');
        expect(own.status).toBe(200);
        expect(own.body.data.totals).toMatchObject({ costUsd: 3, runs: 1 });

        const visible = await call(viewer.cookie, '/api/costs?by=issue');
        expect(visible.status).toBe(200);
        expect(visible.body.data.totals).toMatchObject({ costUsd: 3, tokensIn: 30 });
        expect(visible.body.data.buckets.map((b: { key: string }) => b.key)).toEqual(['beta:T-1']);
        expect(visible.body.data.monthly.map((m: { month: string }) => m.month)).toEqual(['2026-02']);

        const empty = await call(outsider.cookie, '/api/costs');
        expect(empty.status).toBe(200);
        expect(empty.body.data.totals.costUsd).toBe(0);
        expect(empty.body.data.buckets).toEqual([]);
        expect(empty.body.data.monthly).toEqual([]);
        expect((await call(outsider.cookie, '/api/costs?project=alpha')).status).toBe(404);

        expect((await server.call('GET', '/api/costs?project=ghost')).status).toBe(404);
        expect((await call(viewer.cookie, '/api/costs?project=ghost')).status).toBe(404);

        // The admin manages members on beta; leaving both users as-is is enough for the checks above.
        expect(adminId).toBeTruthy();

        for (const path of [
            '/api/costs?by=nope',
            '/api/costs?project=',
            '/api/costs?from=not-a-date',
            '/api/costs?from=2026-13-01',
            '/api/costs?to=2026-02-30',
            '/api/costs?from=2026-03-01&to=2026-01-01',
        ]) {
            const res = await server.call('GET', path);
            expect({ path, status: res.status }).toEqual({ path, status: 400 });
        }
    });
});
