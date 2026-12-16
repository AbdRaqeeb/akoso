import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadProject, registerProject } from '@akoso/config';
import { newRegistry, newScheduler, type PipelineContext, runTask, type Scheduler } from '@akoso/core';
import { openDb } from '@akoso/db';
import { nowIso, runSync } from '@akoso/shared';
import mockRunner from '../../../../adapters/runners/mock/src/index';
import { newTestServer, TEST_ADMIN } from '../utils/server';

let server: Awaited<ReturnType<typeof newTestServer>>;
let schedulers: Scheduler[] = [];

function sh(cwd: string, ...args: string[]) {
    const result = runSync(['git', '-C', cwd, ...args]);
    if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
}

function addRepo(name: string): string {
    const repo = join(server.dir, 'repos', name);
    mkdirSync(join(repo, '.akoso'), { recursive: true });
    sh(server.dir, 'init', '-q', '-b', 'main', repo);
    sh(repo, 'config', 'user.email', 'test@example.com');
    sh(repo, 'config', 'user.name', 'Test');
    writeFileSync(join(repo, 'README.md'), '# app\n');
    const config = {
        project: name,
        base_branch: 'main',
        worktree_root: join(server.dir, 'worktrees', name),
        tasks: { source: 'native', file: '' },
        agents: {
            builder: { runner: 'mock', model: '', timeout_min: 1 },
            verifier: { runner: 'mock', model: '', timeout_min: 1 },
            researcher: { runner: 'mock', model: '', timeout_min: 1 },
            lead: { runner: 'mock', model: '', timeout_min: 5 },
        },
        commands: { setup: [], checks: [], pre_merge: [], check_timeout_min: 1, setup_timeout_min: 1 },
        limits: { fix_rounds: 0, auto_merge: false, requeue_attempts: 0, builders: 0, verifiers: 0 },
        isolation: { env_script: '' },
        push: { enabled: false, remote: 'origin', branch: '', no_verify: true },
    };
    writeFileSync(join(repo, '.akoso', 'config.json'), `${JSON.stringify(config, null, 4)}\n`);
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-q', '-m', 'init');
    registerProject(server.db, repo, name);
    return repo;
}

async function waitUntil(check: () => boolean, timeoutMs = 5000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
        if (Date.now() > deadline) throw new Error('timed out waiting for condition');
        await Bun.sleep(10);
    }
}

function as(cookie: string) {
    return {
        call: (method: string, path: string, json?: unknown) =>
            server.call(method, path, json, { headers: { cookie } }),
    };
}

async function waitForDrafts(goalId: number, count: number): Promise<{ approvalId: number; drafts: number }> {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
        const res = await server.call('GET', `/api/goals/${goalId}`);
        const plan = res.body.data?.plan as
            | { pendingApproval: { id: number } | null; drafts: { key: string }[] }
            | undefined;
        if (plan?.pendingApproval && plan.drafts.length >= count) {
            return { approvalId: plan.pendingApproval.id, drafts: plan.drafts.length };
        }
        await Bun.sleep(10);
    }
    throw new Error('timed out waiting for drafts');
}

beforeEach(async () => {
    schedulers = [];
    const registry = newRegistry();
    registry.registerRunner(mockRunner);
    server = await newTestServer({ registry });
    addRepo('alpha');
    addRepo('beta');
});

afterEach(async () => {
    await Promise.all(schedulers.map((scheduler) => scheduler.shutdown()));
    schedulers = [];
    server.close();
    rmSync(server.dir, { recursive: true, force: true });
});

describe('approvals API', () => {
    test('lists visible approvals, enforces decide permissions and dispatches plan/agent/budget decisions', async () => {
        const adminId = server.authAdmin.users().find((u) => u.email === TEST_ADMIN.email)?.id ?? '';
        const owner = await server.createUser({ name: 'Olive', email: 'olive-approvals@example.com' });
        const member = await server.createUser({ name: 'Miles', email: 'miles-approvals@example.com' });
        const viewer = await server.createUser({ name: 'Vera', email: 'vera-approvals@example.com' });
        const outsider = await server.createUser({ name: 'Otto', email: 'otto-approvals@example.com' });
        server.access.grant('alpha', owner.id, 'owner', adminId);
        server.access.grant('alpha', member.id, 'member', adminId);
        server.access.grant('alpha', viewer.id, 'viewer', adminId);
        const admin = as(await server.login(TEST_ADMIN.email, TEST_ADMIN.password));
        const asOwner = as(owner.cookie);
        const asMember = as(member.cookie);
        const asViewer = as(viewer.cookie);
        const asOutsider = as(outsider.cookie);

        const goal = await admin.call('POST', '/api/goals', { title: 'Auth', project: 'alpha' });
        const goalId = goal.body.data.id as number;
        const started = await admin.call('POST', `/api/goals/${goalId}/plan`, {});
        expect(started.status).toBe(202);
        const { approvalId } = await waitForDrafts(goalId, 3);

        const global = server.repo.approvals.create({
            project: null,
            kind: 'budget',
            subject: 'budget:portfolio:default',
            payload: { summary: 'Override portfolio budget', budgetScope: 'portfolio', budgetTarget: 'default' },
        });

        // Listing: project approvals visible to members/viewers; hidden projects absent; global admin-only.
        const forViewer = await asViewer.call('GET', '/api/approvals');
        expect(forViewer.status).toBe(200);
        expect(forViewer.body.data.map((item: { id: number }) => item.id)).toEqual([approvalId]);
        expect(forViewer.body.data[0]).toMatchObject({
            kind: 'plan',
            status: 'pending',
            subject: `goal:${goalId}`,
            requesterAgent: 'lead',
        });
        expect(
            (await asOwner.call('GET', '/api/approvals')).body.data.some((a: { id: number }) => a.id === approvalId)
        ).toBe(true);
        const forOutsider = await asOutsider.call('GET', '/api/approvals');
        expect(forOutsider.body.data).toEqual([]);
        expect((await asOutsider.call('GET', '/api/approvals?project=alpha')).status).toBe(404);
        expect((await asOutsider.call('GET', `/api/approvals/${approvalId}`)).status).toBe(404);
        expect(
            (await asOutsider.call('POST', `/api/approvals/${approvalId}/decide`, { decision: 'approve' })).status
        ).toBe(404);
        expect((await asMember.call('GET', `/api/approvals/${global.id}`)).status).toBe(403);
        expect(
            (await asMember.call('POST', `/api/approvals/${global.id}/decide`, { decision: 'approve' })).status
        ).toBe(403);
        const forAdmin = await admin.call('GET', '/api/approvals');
        expect(forAdmin.body.data.map((item: { id: number }) => item.id).sort((a: number, b: number) => a - b)).toEqual(
            [approvalId, global.id].sort((a, b) => a - b)
        );

        // Viewer can read but not decide.
        expect((await asViewer.call('GET', `/api/approvals/${approvalId}`)).status).toBe(200);
        expect(
            (await asViewer.call('POST', `/api/approvals/${approvalId}/decide`, { decision: 'approve' })).status
        ).toBe(403);
        // Revise needs a note.
        expect(
            (await asMember.call('POST', `/api/approvals/${approvalId}/decide`, { decision: 'revise' })).status
        ).toBe(400);
        // Plan approve moves drafts and records attribution/activity.
        const approved = await asMember.call('POST', `/api/approvals/${approvalId}/decide`, {
            decision: 'approve',
            note: 'ship the plan',
        });
        expect(approved.status).toBe(200);
        expect(approved.body.data.approval).toMatchObject({
            id: approvalId,
            status: 'approved',
            decidedBy: member.id,
            note: 'ship the plan',
        });
        expect(approved.body.data.effects.issues).toHaveLength(3);
        const issues = await admin.call('GET', '/api/issues?project=alpha');
        expect(issues.body.data.every((issue: { status: string; labels: string[] }) => issue.status === 'todo')).toBe(
            true
        );
        expect(issues.body.data.every((issue: { labels: string[] }) => !issue.labels.includes('draft'))).toBe(true);
        const activity = server.repo.activity
            .list({ project: 'alpha', limit: 50 })
            .find((item) => item.kind === 'approval.decided' && item.data.approvalId === approvalId);
        expect(activity).toMatchObject({ actor: member.id, data: { decision: 'approve', note: 'ship the plan' } });
        expect(
            (await asMember.call('POST', `/api/approvals/${approvalId}/decide`, { decision: 'approve' })).status
        ).toBe(409);
        // Decided approvals show with ?status=all.
        const all = await asMember.call('GET', '/api/approvals?status=all');
        expect(
            all.body.data.some((a: { id: number; status: string }) => a.id === approvalId && a.status === 'approved')
        ).toBe(true);

        // Agent approval: approve writes the file and syncs agents; reject writes nothing.
        const agentApproval = server.repo.approvals.create({
            project: 'alpha',
            kind: 'agent',
            subject: 'agent:security-reviewer',
            requestedBy: 'alice',
            payload: {
                project: 'alpha',
                name: 'security-reviewer',
                role: 'verifier',
                runner: 'mock',
                model: 'sec-model',
                skills: ['security'],
                manager: 'lead',
                timeout_min: 20,
                heartbeat_min: 15,
                wake_on: ['approved'],
                instructions: 'Review security.',
                requesterAgent: 'lead',
                summary: 'Create security reviewer',
            },
        });
        const agentApproved = await asOwner.call('POST', `/api/approvals/${agentApproval.id}/decide`, {
            decision: 'approve',
        });
        expect(agentApproved.status).toBe(200);
        expect(agentApproved.body.data.approval.status).toBe('approved');
        const agentFile = join(server.dir, 'repos', 'alpha', '.akoso', 'agents', 'security-reviewer.md');
        expect(existsSync(agentFile)).toBe(true);
        expect(readFileSync(agentFile, 'utf8')).toContain('Review security.');
        const listedAgents = await admin.call('GET', '/api/projects/alpha/agents');
        expect(
            listedAgents.body.data.some(
                (agent: { name: string; role: string; model: string }) =>
                    agent.name === 'security-reviewer' && agent.role === 'verifier' && agent.model === 'sec-model'
            )
        ).toBe(true);
        const rejectedAgent = server.repo.approvals.create({
            project: 'alpha',
            kind: 'agent',
            subject: 'agent:later-agent',
            payload: {
                project: 'alpha',
                name: 'later-agent',
                role: 'builder',
                runner: 'mock',
                requesterAgent: 'lead',
            },
        });
        expect(
            (await asMember.call('POST', `/api/approvals/${rejectedAgent.id}/decide`, { decision: 'reject' })).status
        ).toBe(200);
        expect(existsSync(join(server.dir, 'repos', 'alpha', '.akoso', 'agents', 'later-agent.md'))).toBe(false);

        // Budget approval: rejected override does not unblock; approved override does.
        const month = new Date().toISOString().slice(0, 7);
        server.repo.cost.insertHistory({
            ts: `${month}-05T10:00:00+00:00`,
            project: 'alpha',
            task: 'T-1',
            agent: 'builder',
            runner: 'mock',
            model: 'm',
            costUsd: 6,
        });
        const budget = await asOwner.call('POST', '/api/budgets', {
            scope: 'project',
            target: 'alpha',
            monthlyCapUsd: 5,
        });
        const budgetId = budget.body.data.id as number;
        const override1 = await asOwner.call('POST', `/api/budgets/${budgetId}/override`);
        const budgetRejected = await asOwner.call('POST', `/api/approvals/${override1.body.data.id}/decide`, {
            decision: 'reject',
            note: 'too much',
        });
        expect(budgetRejected.status).toBe(200);
        const afterReject = await asOwner.call('GET', '/api/budgets?project=alpha');
        expect(afterReject.body.data[0]).toMatchObject({ state: 'exceeded', overridden: false });
        const override2 = await asOwner.call('POST', `/api/budgets/${budgetId}/override`);
        expect(override2.body.data.id).not.toBe(override1.body.data.id);
        const budgetApproved = await asMember.call('POST', `/api/approvals/${override2.body.data.id}/decide`, {
            decision: 'approve',
        });
        expect(budgetApproved.status).toBe(200);
        const afterApprove = await asOwner.call('GET', '/api/budgets?project=alpha');
        expect(afterApprove.body.data[0]).toMatchObject({
            state: 'overridden',
            overridden: true,
            approvalId: override2.body.data.id,
        });
    });

    test('merge approval flow with auto_merge false, decisions, and requester wake evidence', async () => {
        const admin = as(await server.login(TEST_ADMIN.email, TEST_ADMIN.password));
        const member = await server.createUser({ name: 'Miles', email: 'miles-merge@example.com' });
        const adminId = server.authAdmin.users().find((u) => u.email === TEST_ADMIN.email)?.id ?? '';
        server.access.grant('alpha', member.id, 'member', adminId);
        const asMember = as(member.cookie);

        const repo = join(server.dir, 'repos', 'alpha');
        const project = loadProject(repo);
        const ctx: PipelineContext = {
            db: server.db,
            registry: server.application.registry,
            project,
            bus: server.application.bus,
            runsRoot: join(server.dir, 'runs', 'alpha'),
        };

        const created = await admin.call('POST', '/api/projects/alpha/issues', {
            title: 'Login form',
            assignee: 'lead',
            status: 'todo',
        });
        const key = created.body.data.key as string;
        const run = await runTask(ctx, key);
        expect(run.state).toBe('passed');
        const pending = await asMember.call('GET', '/api/approvals?project=alpha&kind=merge');
        expect(pending.body.data).toHaveLength(1);
        const approval = pending.body.data[0];
        expect(approval).toMatchObject({
            project: 'alpha',
            kind: 'merge',
            status: 'pending',
            subject: `issue:${key}`,
            payload: { runId: run.id, issueKey: key, requesterAgent: 'lead' },
        });
        const merged = await asMember.call('POST', `/api/approvals/${approval.id}/decide`, {
            decision: 'approve',
            note: 'merge it',
        });
        expect(merged.status).toBe(200);
        expect(merged.body.data.approval).toMatchObject({ status: 'approved', decidedBy: member.id });
        expect(merged.body.data.effects.run.state).toBe('merged');
        const issue = await admin.call('GET', `/api/projects/alpha/issues/${key}`);
        expect(issue.body.data.status).toBe('done');
        expect(sh(repo, 'log', '--format=%s', '-1')).toContain(`(${key})`);

        // Second task: reject keeps the branch unmerged, blocks the issue, posts the note and wakes lead.
        const second = await admin.call('POST', '/api/projects/alpha/issues', {
            title: 'Profile page',
            assignee: 'lead',
            status: 'todo',
        });
        const key2 = second.body.data.key as string;
        const run2 = await runTask(ctx, key2);
        expect(run2.state).toBe('passed');
        const pending2 = await asMember.call('GET', '/api/approvals?project=alpha&kind=merge&status=pending');
        const approval2 = pending2.body.data.find((item: { subject: string }) => item.subject === `issue:${key2}`);
        expect(approval2).toBeTruthy();
        expect(() => sh(repo, 'log', '--format=%s', '-1').includes(`(${key2})`)).not.toThrow();
        const rejected = await asMember.call('POST', `/api/approvals/${approval2.id}/decide`, {
            decision: 'reject',
            note: 'wait for design',
        });
        expect(rejected.status).toBe(200);
        expect(rejected.body.data.approval.status).toBe('rejected');
        expect(rejected.body.data.effects.run).toMatchObject({ state: 'needs-human' });
        const blocked = await admin.call('GET', `/api/projects/alpha/issues/${key2}`);
        expect(blocked.body.data.status).toBe('blocked');
        expect(blocked.body.data.blockedReason).toContain('wait for design');
        expect(blocked.body.data.comments.at(-1).body).toContain('wait for design');

        const scheduler = newScheduler(() => ctx, { once: true, intervalMs: 5, heartbeatsPerTick: 10 });
        schedulers.push(scheduler);
        await scheduler.tick();
        await waitUntil(() => {
            const list = server.repo.run.list({ project: 'alpha', kind: 'heartbeat' });
            return list.length >= 1 && list.every((item) => ['done', 'failed', 'stopped'].includes(item.state));
        });
        const heartbeat = server.repo.run.list({ project: 'alpha', kind: 'heartbeat' })[0]!;
        expect(heartbeat).toMatchObject({ agent: 'lead', state: 'done' });
        expect(heartbeat.data.reasons).toContain('approved');
        const prompt = readFileSync(join(heartbeat.artifactDir as string, 'heartbeat.md'), 'utf8');
        expect(prompt).toContain('wait for design');
        expect(prompt).toContain('rejected');

        // Revision note is also sent back and wakes the requester.
        const third = await admin.call('POST', '/api/projects/alpha/issues', {
            title: 'Settings page',
            assignee: 'lead',
            status: 'todo',
        });
        const key3 = third.body.data.key as string;
        const run3 = await runTask(ctx, key3);
        expect(run3.state).toBe('passed');
        const pending3 = await asMember.call('GET', '/api/approvals?project=alpha&kind=merge&status=pending');
        const approval3 = pending3.body.data.find((item: { subject: string }) => item.subject === `issue:${key3}`);
        const revised = await asMember.call('POST', `/api/approvals/${approval3.id}/revise`, {
            note: 'add tests first',
        });
        expect(revised.status).toBe(200);
        expect(revised.body.data.approval).toMatchObject({
            status: 'revision',
            note: 'add tests first',
            decidedBy: member.id,
        });
        expect(revised.body.data.effects.run).toMatchObject({
            state: 'needs-human',
            step: 'approval: merge revise requested',
        });
        await scheduler.tick();
        await waitUntil(() => {
            const list = server.repo.run.list({ project: 'alpha', kind: 'heartbeat' });
            return list.length >= 2 && list.every((item) => ['done', 'failed', 'stopped'].includes(item.state));
        });
        const secondHeartbeat = server.repo.run.list({ project: 'alpha', kind: 'heartbeat' })[0]!;
        const secondPrompt = readFileSync(join(secondHeartbeat.artifactDir as string, 'heartbeat.md'), 'utf8');
        expect(secondPrompt).toContain('add tests first');
        expect(secondPrompt).toContain('revision requested');
        expect(sh(repo, 'status', '--porcelain')).toBe('');
    });
});
