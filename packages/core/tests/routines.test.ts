import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatAgentFile, initProject, loadProject, type ResolvedProject } from '@akoso/config';
import { type Database, openDb } from '@akoso/db';
import mockRunner from '@akoso/runner-mock';
import { isAppError, nowIso, runSync } from '@akoso/shared';
import {
    type IssueService,
    newActivityRepository,
    newEventBus,
    newHeartbeatService,
    newIssueServiceFromDb,
    newRegistry,
    newRoutineRepository,
    newRoutineService,
    newRoutineServiceFromDb,
    newRunRepository,
    newScheduler,
    type PipelineContext,
    type RoutineService,
    type Scheduler,
} from '../src';

let root: string;
let saved: NodeJS.ProcessEnv;
let db: Database;
let routines: RoutineService;
let issues: IssueService;

function addProject(name: string, path = join(root, name)): void {
    const now = nowIso();
    db.run('INSERT OR IGNORE INTO projects (name, path, created_at, updated_at) VALUES (?, ?, ?, ?)', [
        name,
        path,
        now,
        now,
    ]);
}

function sh(cwd: string, ...args: string[]) {
    const result = runSync(['git', '-C', cwd, ...args]);
    if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
}

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-routines-'));
    saved = { ...process.env };
    process.env.XDG_CONFIG_HOME = join(root, 'config');
    process.env.XDG_DATA_HOME = join(root, 'data');
    process.env.LOCALAPPDATA = join(root, 'local');
    delete process.env.AKOSO_MOCK_DELAY;
    db = openDb(join(root, 'a.db'));
    addProject('p');
    routines = newRoutineServiceFromDb({ DB: db });
    issues = newIssueServiceFromDb({ DB: db });
});

afterEach(() => {
    db.close(true);
    process.env = saved;
    rmSync(root, { recursive: true, force: true });
});

describe('routines service', () => {
    test('creates, validates, rotates secrets and lists routines', () => {
        const created = routines.create({
            project: 'p',
            name: 'Daily report',
            cron: '0 9 * * *',
            issueTemplate: {
                title: 'Daily report {{date}}',
                body: 'Payload {{payload.missing}}',
                labels: ['routine', 'ops'],
                acceptance: ['Report exists'],
                priority: 1,
            },
            assignee: 'builder',
        });
        expect(created).toMatchObject({
            project: 'p',
            name: 'Daily report',
            cron: '0 9 * * *',
            assignee: 'builder',
            enabled: true,
            lastRunAt: null,
            issueTemplate: {
                title: 'Daily report {{date}}',
                body: 'Payload {{payload.missing}}',
                labels: ['routine', 'ops'],
                acceptance: ['Report exists'],
                priority: 1,
            },
        });
        expect(created.webhookSecret).toMatch(/^[0-9a-f]{64}$/);

        expect(() =>
            routines.create({
                project: 'p',
                name: 'Daily report',
                cron: '0 9 * * *',
                issueTemplate: { title: 'Duplicate' },
            })
        ).toThrow('already exists');
        expect(() =>
            routines.create({
                project: 'p',
                name: 'Bad cron',
                cron: '61 * * * *',
                issueTemplate: { title: 'Bad' },
            })
        ).toThrow(/cron/);
        expect(() =>
            routines.create({
                project: 'p',
                name: 'Bad template',
                cron: '* * * * *',
                issueTemplate: { title: ' ' },
            })
        ).toThrow(/title/);

        const second = routines.create({
            project: 'p',
            name: 'Hourly',
            cron: '0 * * * *',
            issueTemplate: { title: 'Hourly check' },
        });
        expect(second.issueTemplate).toEqual({
            title: 'Hourly check',
            body: '',
            acceptance: [],
            labels: [],
            priority: 2,
        });
        expect(second.webhookSecret).not.toBe(created.webhookSecret);

        const listed = routines.list({ project: 'p' });
        expect(listed.map((r) => r.name)).toEqual(['Daily report', 'Hourly']);
        expect(routines.list({ project: 'p', enabled: true })).toHaveLength(2);
        expect(routines.list({ project: 'missing' })).toEqual([]);

        const updated = routines.update(
            created.id,
            { enabled: false, assignee: null, cron: '*/5 * * * *', rotateSecret: true },
            'alice'
        );
        expect(updated).toMatchObject({
            enabled: false,
            assignee: null,
            cron: '*/5 * * * *',
            updatedBy: 'alice',
        });
        expect(updated.webhookSecret).not.toBe(created.webhookSecret);
        expect(() => routines.update(created.id, { cron: 'nope' })).toThrow();
        expect(routines.delete(second.id)).toBe(true);
        expect(routines.delete(second.id)).toBe(false);
        expect(routines.get(second.id)).toBeNull();
        try {
            routines.require(999);
            throw new Error('expected require to fail');
        } catch (error) {
            expect(isAppError(error, 'routine/not-found')).toBe(true);
        }
    });

    test('manual and webhook triggers render date/payload into a todo issue, activity and lastRunAt', () => {
        const routine = routines.create({
            project: 'p',
            name: 'Deploy note',
            cron: '* * * * *',
            assignee: 'reviewer',
            issueTemplate: {
                title: 'Release {{payload.version}} on {{date}}',
                body: 'env={{payload.env}} nested={{payload.target.name}} num={{payload.count}} missing={{payload.nope}}',
                labels: ['release', '{{payload.env}}'],
                acceptance: ['Check {{payload.version}}'],
                priority: 0,
            },
        });
        const result = routines.trigger(routine.id, {
            source: 'webhook',
            payload: { version: '1.2.3', env: 'prod', target: { name: 'eu' }, count: 3 },
            now: new Date('2030-12-16T10:04:00Z'),
        });
        expect(result).not.toBeNull();
        expect(result?.source).toBe('webhook');
        expect(result?.issue).toMatchObject({
            project: 'p',
            key: 'T-1',
            title: 'Release 1.2.3 on 2030-12-16',
            body: 'env=prod nested=eu num=3 missing=',
            labels: ['prod', 'release'],
            acceptance: ['Check 1.2.3'],
            priority: 0,
            assignee: 'reviewer',
            status: 'todo',
            source: 'routine',
            sourceRef: `routine:${routine.id}`,
        });
        expect(result?.routine.lastRunAt).toStartWith('2030-12-16T10:04:00');
        expect(routines.require(routine.id).lastRunAt).toBe(result?.routine.lastRunAt ?? null);

        const activity = newActivityRepository({ DB: db }).list({ project: 'p' });
        expect(activity[0]).toMatchObject({
            kind: 'routine.triggered',
            task: 'T-1',
            actor: 'routine:Deploy note',
        });
        expect(activity[0]?.data).toMatchObject({
            routineId: routine.id,
            source: 'webhook',
            issueKey: 'T-1',
            assignee: 'reviewer',
        });

        // Manual trigger is not blocked by the same minute.
        const manual = routines.trigger(routine.id, {
            source: 'manual',
            payload: { env: 'staging' },
            now: new Date('2030-12-16T10:04:30Z'),
        });
        expect(manual?.issue.key).toBe('T-2');
        expect(manual?.issue.title).toBe('Release  on 2030-12-16');

        // Cron fires once per minute.
        const firstCron = routines.trigger(routine.id, {
            source: 'cron',
            now: new Date('2030-12-16T10:05:00Z'),
        });
        expect(firstCron?.issue.key).toBe('T-3');
        expect(routines.trigger(routine.id, { source: 'cron', now: new Date('2030-12-16T10:05:40Z') })).toBeNull();
        expect(routines.trigger(routine.id, { source: 'cron', now: new Date('2030-12-16T10:06:00Z') })?.issue.key).toBe(
            'T-4'
        );

        // Unknown placeholders stay as written.
        const other = routines.create({
            project: 'p',
            name: 'Unknown placeholder',
            cron: '* * * * *',
            issueTemplate: { title: 'Hi {{who}}' },
        });
        expect(routines.trigger(other.id)?.issue.title).toBe('Hi {{who}}');

        const disabled = routines.create({
            project: 'p',
            name: 'Paused',
            cron: '* * * * *',
            enabled: false,
            issueTemplate: { title: 'Nope' },
        });
        try {
            routines.trigger(disabled.id);
            throw new Error('expected disabled trigger to fail');
        } catch (error) {
            expect(isAppError(error, 'routine/disabled')).toBe(true);
        }
    });
});

describe('routines with heartbeat wake and scheduler', () => {
    let repo: string;
    let project: ResolvedProject;
    let ctx: PipelineContext;
    let now: number;
    let schedulers: Scheduler[] = [];

    function scheduler(): Scheduler {
        const made = newScheduler(() => ctx, {
            now: () => now,
            intervalMs: 5,
            heartbeatsPerTick: 10,
        });
        schedulers.push(made);
        return made;
    }

    const hbRuns = () => newRunRepository({ DB: db }).list({ project: 'app', kind: 'heartbeat' });

    async function waitUntil(check: () => boolean, timeoutMs = 3000): Promise<void> {
        const deadline = Date.now() + timeoutMs;
        while (!check()) {
            if (Date.now() > deadline) throw new Error('timed out waiting for condition');
            await Bun.sleep(10);
        }
    }

    beforeEach(() => {
        repo = join(root, 'app');
        mkdirSync(repo, { recursive: true });
        sh(root, 'init', '-q', '-b', 'main', repo);
        sh(repo, 'config', 'user.email', 't@example.com');
        sh(repo, 'config', 'user.name', 't');
        writeFileSync(join(repo, 'README.md'), '# app\n');
        sh(repo, 'add', '.');
        sh(repo, 'commit', '-q', '-m', 'init');
        initProject(db, repo, 'app');
        sh(repo, 'add', '-A');
        sh(repo, 'commit', '-q', '-m', 'akoso config');
        mkdirSync(join(repo, '.akoso', 'agents'), { recursive: true });
        writeFileSync(
            join(repo, '.akoso', 'agents', 'scout.md'),
            formatAgentFile({
                role: 'builder',
                runner: 'mock',
                model: '',
                skills: [],
                manager: null,
                timeout_min: 5,
                heartbeat_min: 0,
                wake_triggers: [],
                instructions: 'Handle routine work.',
            })
        );
        project = loadProject(repo);
        project.limits.builders = 0;
        project.limits.verifiers = 0;
        project.limits.auto_merge = false;
        project.limits.autopilot = false;
        project.commands.checks = [];
        project.commands.setup = [];
        const registry = newRegistry();
        registry.registerRunner(mockRunner);
        ctx = { db, registry, project, bus: newEventBus(), runsRoot: join(root, 'runs') };
        now = Date.parse('2030-01-01T00:00:00Z');
    });

    afterEach(async () => {
        await Promise.all(schedulers.map((s) => s.shutdown()));
        schedulers = [];
    });

    test('a routine issue wakes its assigned agent once even without wake_on triggers', async () => {
        const routine = newRoutineService({
            routines: newRoutineRepository({ DB: db }),
            issue: newIssueServiceFromDb({ DB: db }),
            activity: newActivityRepository({ DB: db }),
        }).create({
            project: 'app',
            name: 'Wake scout',
            cron: '* * * * *',
            assignee: 'scout',
            issueTemplate: { title: 'Wake up {{date}}' },
            enabled: false,
        });
        // Insert directly in enabled state to test heartbeat scan outside cron scheduling.
        db.run('UPDATE routines SET enabled = 1 WHERE id = ?', [routine.id]);
        const triggered = routines.trigger(routine.id, { source: 'manual', now });
        expect(triggered?.issue.assignee).toBe('scout');

        const heartbeat = newHeartbeatService({
            db,
            registry: ctx.registry,
            bus: ctx.bus,
            runsRoot: ctx.runsRoot,
        });
        const due = heartbeat.due(project, now);
        const scout = due.find((candidate) => candidate.agent.name === 'scout');
        expect(scout?.reasons).toEqual(['assigned']);

        const s = scheduler();
        // A fresh routine issue on the next day wakes the agent through the scheduler tick.
        now = Date.parse('2030-01-02T00:00:00Z');
        await s.tick();
        await waitUntil(() => hbRuns().length >= 1 && hbRuns().every((run) => run.state === 'done'));
        const runs = hbRuns();
        expect(runs[0]?.agent).toBe('scout');
        expect(runs[0]?.data.reasons).toEqual(['assigned']);
    });

    test('scheduler fires matching cron routines once per minute, skips disabled, logs bad crons and continues', async () => {
        const appRoutines = newRoutineServiceFromDb({ DB: db, bus: ctx.bus });
        const daily = appRoutines.create({
            project: 'app',
            name: 'Every minute',
            cron: '* * * * *',
            assignee: 'scout',
            issueTemplate: {
                title: 'Cron issue {{date}}',
                body: 'from cron {{payload.absent}}',
                labels: ['cron'],
            },
        });
        const disabled = appRoutines.create({
            project: 'app',
            name: 'Disabled',
            cron: '* * * * *',
            issueTemplate: { title: 'Should not exist' },
            enabled: false,
        });
        // Inject an invalid cron directly (the service refuses to create one).
        const bad = appRoutines.create({
            project: 'app',
            name: 'Broken cron',
            cron: '* * * * *',
            issueTemplate: { title: 'Broken' },
        });
        db.run('UPDATE routines SET cron = ? WHERE id = ?', ['not a cron', bad.id]);

        const s = scheduler();
        await s.tick();
        await waitUntil(() => hbRuns().length === 1 && hbRuns().every((run) => run.state === 'done'));
        let appIssues = issues.list({ project: 'app' });
        expect(appIssues.map((issue) => issue.title)).toEqual(['Cron issue 2030-01-01']);
        expect(appIssues[0]).toMatchObject({
            project: 'app',
            assignee: 'scout',
            status: 'todo',
            source: 'routine',
            labels: ['cron'],
        });
        expect(appRoutines.require(daily.id).lastRunAt).toStartWith('2030-01-01T00:00:00');
        expect(appRoutines.require(disabled.id).lastRunAt).toBeNull();
        expect(appRoutines.require(bad.id).lastRunAt).toBeNull();

        const activity = newActivityRepository({ DB: db }).list({ project: 'app' });
        expect(activity.some((a) => a.kind === 'routine.failed' && a.message.includes('Broken cron'))).toBe(true);

        // Same minute again: nothing new.
        await s.tick();
        await Bun.sleep(30);
        expect(issues.list({ project: 'app' })).toHaveLength(1);
        expect(hbRuns()).toHaveLength(1);

        // Next minute: fires once more and wakes the agent for the new issue.
        now += 60_000;
        await s.tick();
        await waitUntil(() => hbRuns().length === 2 && hbRuns().every((run) => run.state === 'done'));
        appIssues = issues.list({ project: 'app' });
        expect(appIssues.map((issue) => issue.title)).toEqual(['Cron issue 2030-01-01', 'Cron issue 2030-01-01']);

        // Disabled routine in a later minute keeps producing nothing.
        await s.tick();
        await Bun.sleep(30);
        expect(appRoutines.require(disabled.id).lastRunAt).toBeNull();
        expect(issues.list({ project: 'app' })).toHaveLength(2);
    });
});
