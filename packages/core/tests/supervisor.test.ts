import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initProject, listProjects, loadProject, saveProject, setConfigKey, updateAgentFileSpec } from '@akoso/config';
import { type Database, openDb } from '@akoso/db';
import mockRunner from '@akoso/runner-mock';
import { runSync } from '@akoso/shared';
import markdownSource from '@akoso/source-markdown';
import {
    newEventBus,
    newIssueServiceFromDb,
    newRegistry,
    newRunRepository,
    newScheduler,
    newSupervisor,
    type PruneOptions,
    type PruneReport,
    type Registry,
    type Scheduler,
    syncSource,
} from '../src';

let root: string;
let saved: NodeJS.ProcessEnv;
let db: Database;
let repo: string;
let registry: Registry;

function sh(cwd: string, ...args: string[]) {
    const r = runSync(['git', '-C', cwd, ...args]);
    if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
}

beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'akoso-sup-'));
    saved = { ...process.env };
    process.env.XDG_CONFIG_HOME = join(root, 'config');
    process.env.XDG_DATA_HOME = join(root, 'data');
    process.env.LOCALAPPDATA = join(root, 'local');
    delete process.env.AKOSO_MOCK;
    delete process.env.AKOSO_MOCK_FAIL_FIRST;
    db = openDb(join(root, 'a.db'));

    repo = join(root, 'app');
    mkdirSync(join(repo, 'docs'), { recursive: true });
    sh(root, 'init', '-q', '-b', 'main', repo);
    sh(repo, 'config', 'user.email', 't@example.com');
    sh(repo, 'config', 'user.name', 't');
    writeFileSync(join(repo, 'README.md'), '# app\n');
    writeFileSync(join(repo, 'docs', 'PLAN.md'), '# Plan\n\n- [ ] **M1.1 Login form** — email and password\n');
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-q', '-m', 'init');
    initProject(db, repo, 'app');
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-q', '-m', 'akoso config');

    const project = loadProject(repo);
    project.tasks.source = 'markdown';
    project.tasks.file = 'docs/PLAN.md';
    project.tasks.id_regex = 'M\\d+\\.\\d+';
    for (const role of ['builder', 'verifier', 'researcher']) {
        project.agents[role] = { runner: 'mock', model: '', timeout_min: 1 };
    }
    project.commands.checks = ['test -f README.md'];
    project.commands.setup = [];
    project.limits.auto_merge = true;
    project.limits.autopilot = true;
    saveProject(repo, project);
    for (const role of ['builder', 'verifier', 'researcher']) {
        updateAgentFileSpec(repo, role, project.agents[role] as { runner: string; model: string; timeout_min: number });
    }
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-q', '-m', 'test config');

    registry = newRegistry();
    registry.registerRunner(mockRunner);
    registry.registerSource(markdownSource);
    await syncSource(db, newIssueServiceFromDb({ DB: db }), 'app', markdownSource, {
        repo,
        options: { ...loadProject(repo).tasks },
    });
});

afterEach(() => {
    db.close(true);
    process.env = saved;
    rmSync(root, { recursive: true, force: true });
});

describe('supervisor', () => {
    test('once runs the scheduler for managed autopilot projects', async () => {
        const supervisor = newSupervisor({
            db,
            registry,
            bus: newEventBus(),
            once: true,
            intervalMs: 5,
        });
        await supervisor.run();
        const run = newRunRepository({ DB: db }).list({ project: 'app', task: 'M1.1', limit: 1 })[0];
        expect(run?.state).toBe('merged');
        expect(newIssueServiceFromDb({ DB: db }).require('app', 'M1.1').status).toBe('done');
    });

    test('paused projects are not scheduled; autopilot changes start and stop them', async () => {
        setConfigKey(repo, 'limits.autopilot', false);
        const logs: string[] = [];
        const supervisor = newSupervisor({
            db,
            registry,
            log: (line) => logs.push(line),
            scanMs: 1,
            intervalMs: 5,
        });
        await supervisor.tick();
        expect(supervisor.activeProjects()).toEqual([]);
        setConfigKey(repo, 'limits.autopilot', true);
        await supervisor.tick();
        expect(supervisor.activeProjects()).toEqual(['app']);
        setConfigKey(repo, 'limits.autopilot', false);
        await supervisor.tick();
        expect(supervisor.activeProjects()).toEqual([]);
        await supervisor.shutdown();
        expect(logs.some((line) => line.includes('autopilot on'))).toBe(true);
        expect(logs.some((line) => line.includes('autopilot off'))).toBe(true);
    });

    test('a tick error on one project does not stop the others', async () => {
        const bad = join(root, 'bad');
        mkdirSync(bad, { recursive: true });
        sh(root, 'init', '-q', '-b', 'main', bad);
        sh(bad, 'config', 'user.email', 't@example.com');
        sh(bad, 'config', 'user.name', 't');
        writeFileSync(join(bad, 'README.md'), '# bad\n');
        sh(bad, 'add', '.');
        sh(bad, 'commit', '-q', '-m', 'init');
        initProject(db, bad, 'bad');
        setConfigKey(bad, 'limits.autopilot', true);
        const logs: string[] = [];
        const supervisor = newSupervisor({
            db,
            registry,
            log: (line) => logs.push(line),
            scanMs: 1,
            intervalMs: 5000,
            createScheduler: (name, load, opts) =>
                name === 'bad'
                    ? ({
                          tick: async () => {
                              throw new Error('boom');
                          },
                          run: async () => {},
                          stop() {},
                          shutdown: async () => {},
                      } as unknown as Scheduler)
                    : newScheduler(load, opts),
        });
        await supervisor.tick();
        expect(logs).toContain('bad: tick error: boom');
        expect(supervisor.activeProjects().sort()).toEqual(['app', 'bad']);
        expect(
            listProjects(db)
                .map((p) => p.name)
                .sort()
        ).toEqual(['app', 'bad']);
        await supervisor.shutdown();
    });

    test('prunes old run artifacts once per day and survives prune errors', async () => {
        setConfigKey(repo, 'limits.autopilot', false);
        let now = Date.UTC(2026, 0, 1, 0, 0, 0);
        const calls: PruneOptions[] = [];
        const report: PruneReport = {
            dryRun: false,
            keepDays: 5,
            keepPerTask: 2,
            cutoff: '2025-12-27T00:00:00.000Z',
            removedRuns: 1,
            keptRuns: 2,
            removedFolders: 1,
            removedFiles: 2,
            removedBytes: 10,
            vacuumed: true,
            runs: [],
        };
        const supervisor = newSupervisor({
            db,
            registry,
            now: () => now,
            retention: { runs_days: 5, keep_last_per_task: 2 },
            prune: (options) => {
                calls.push(options);
                return report;
            },
        });
        await supervisor.tick();
        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({
            DB: db,
            keepDays: 5,
            keepPerTask: 2,
            dryRun: false,
            vacuum: true,
        });
        now += 60 * 60 * 1000;
        await supervisor.tick();
        expect(calls).toHaveLength(1);
        now += 24 * 60 * 60 * 1000;
        await supervisor.tick();
        expect(calls).toHaveLength(2);
        await supervisor.shutdown();

        let failures = 0;
        const failing = newSupervisor({
            db,
            registry,
            now: () => now,
            prune: () => {
                failures++;
                throw new Error('disk full');
            },
        });
        await expect(failing.tick()).resolves.toBeDefined();
        expect(failures).toBe(1);
        await failing.shutdown();
    });
});
