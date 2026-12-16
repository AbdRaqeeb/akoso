import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initProject, loadProject, loadSettings, registerProject, setConfigKey, updateSettings } from '@akoso/config';
import { type Database, openDb } from '@akoso/db';
import { isAppError, runSync } from '@akoso/shared';
import {
    createRepositories,
    newAgentRepository,
    newAgentService,
    newApprovalDecisionService,
    newConfigHistoryService,
    newRegistry,
} from '../src';

let root: string;
let saved: NodeJS.ProcessEnv;
let db: Database;
let repoPath: string;

function sh(cwd: string, ...args: string[]) {
    const result = runSync(['git', '-C', cwd, ...args]);
    if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
}

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-history-'));
    saved = { ...process.env };
    process.env.XDG_CONFIG_HOME = join(root, 'config');
    process.env.XDG_DATA_HOME = join(root, 'data');
    process.env.LOCALAPPDATA = join(root, 'local');
    db = openDb(join(root, 'test.db'));
    repoPath = join(root, 'app');
    mkdirSync(repoPath, { recursive: true });
    sh(root, 'init', '-q', '-b', 'main', repoPath);
    sh(repoPath, 'config', 'user.email', 't@example.com');
    sh(repoPath, 'config', 'user.name', 't');
    writeFileSync(join(repoPath, 'README.md'), '# app\n');
    sh(repoPath, 'add', '.');
    sh(repoPath, 'commit', '-q', '-m', 'init');
    initProject(db, repoPath, 'app');
    sh(repoPath, 'add', '-A');
    sh(repoPath, 'commit', '-q', '-m', 'config');
});

afterEach(() => {
    db.close(true);
    process.env = saved;
    rmSync(root, { recursive: true, force: true });
});

describe('config history service', () => {
    test('records, lists and filters snapshots with who, diff and action', () => {
        const service = newConfigHistoryService({ db });
        setConfigKey(repoPath, 'limits.fix_rounds', 5, {
            history: service,
            actor: 'ada',
            project: 'app',
            action: 'set limits.fix_rounds',
        });
        const entries = service.list({ project: 'app' });
        expect(entries).toHaveLength(1);
        expect(entries[0]).toMatchObject({
            project: 'app',
            target: 'config',
            path: '.akoso/config.json',
            who: 'ada',
            action: 'set limits.fix_rounds',
        });
        expect(entries[0]?.snapshot).toContain('"fix_rounds": 5');
        expect(entries[0]?.previous).toContain('"fix_rounds": 2');
        expect(entries[0]?.diff).toMatch(/\+\s+"fix_rounds": 5/);
        expect(entries[0]?.createdAt).toBeTruthy();

        updateSettings({ retention: { runs_days: 9 } }, { history: service, actor: 'admin', project: null });
        expect(service.list({ project: 'app' })).toHaveLength(1);
        expect(service.list()).toHaveLength(2);
        expect(service.list({ includeGlobal: false })).toHaveLength(1);
        expect(service.list({ projects: ['app'], includeGlobal: true })).toHaveLength(2);
        expect(service.list({ projects: [], includeGlobal: false })).toEqual([]);
        const firstEntry = entries[0];
        expect(firstEntry).toBeTruthy();
        expect(service.get(firstEntry?.id ?? 0)).toMatchObject({ path: '.akoso/config.json' });
        expect(() => service.require(999)).toThrow(/no config history entry 999/);
    });

    test('rolls back config, settings and agent snapshots, recording rollback entries', () => {
        const service = newConfigHistoryService({ db });
        setConfigKey(repoPath, 'limits.fix_rounds', 5, { history: service, actor: 'ada', project: 'app' });
        const first = service.list({ project: 'app' })[0];
        if (!first) throw new Error('expected config history entry');
        setConfigKey(repoPath, 'limits.fix_rounds', 7, { history: service, actor: 'ada', project: 'app' });
        const rolled = service.rollback(first.id, 'bob');
        expect(rolled.restored.id).toBe(first.id);
        expect(rolled.entry).toMatchObject({ project: 'app', target: 'config', who: 'bob' });
        expect(rolled.entry.action).toContain(`rollback of history #${first.id}`);
        expect(rolled.entry.diff).toMatch(/-\s+"fix_rounds": 7/);
        expect(rolled.entry.diff).toMatch(/\+\s+"fix_rounds": 5/);
        expect(loadProject(repoPath).limits.fix_rounds).toBe(5);
        expect(service.list({ project: 'app' })[0]?.id).toBe(rolled.entry.id);

        updateSettings({ retention: { runs_days: 7 } }, { history: service, actor: 'admin', project: null });
        const settings1 = service.list({ target: 'settings' })[0];
        if (!settings1) throw new Error('expected settings history entry');
        updateSettings({ retention: { runs_days: 14 } }, { history: service, actor: 'admin', project: null });
        expect(loadSettings().retention.runs_days).toBe(14);
        const restored = service.rollback(settings1.id, 'ada');
        expect(restored.entry).toMatchObject({ project: null, target: 'settings', who: 'ada' });
        expect(loadSettings().retention.runs_days).toBe(7);

        setConfigKey(repoPath, 'agents.builder.model', 'first-model', {
            history: service,
            actor: 'ada',
            project: 'app',
        });
        const agentEntry = service.list({ project: 'app', target: 'agent' })[0];
        if (!agentEntry) throw new Error('expected agent history entry');
        setConfigKey(repoPath, 'agents.builder.model', 'second-model', {
            history: service,
            actor: 'ada',
            project: 'app',
        });
        // Simulate a hand edit/deletion outside Akoso, then restore the file snapshot.
        const agentFile = join(repoPath, '.akoso', 'agents', 'builder.md');
        rmSync(agentFile, { force: true });
        const agentRollback = service.rollback(agentEntry.id, 'bob');
        expect(agentRollback.entry).toMatchObject({ target: 'agent', path: '.akoso/agents/builder.md', who: 'bob' });
        expect(readFileSync(agentFile, 'utf8')).toBe(agentEntry.snapshot);
        expect(loadProject(repoPath).agents.builder?.model).toBe('first-model');
        expect(newAgentRepository({ DB: db }).get('app', 'builder')?.model).toBe('first-model');
    });

    test('unknown ids and invalid snapshots fail clearly', () => {
        const service = newConfigHistoryService({ db });
        try {
            service.rollback(404, 'ada');
            throw new Error('expected not found');
        } catch (error) {
            expect(isAppError(error, 'config-history/not-found')).toBe(true);
        }
        const bad = createRepositories(db).configHistory.create({
            project: 'app',
            target: 'config',
            path: '.akoso/config.json',
            snapshot: 'not json',
            previous: null,
            diff: '',
            who: 'x',
        });
        expect(() => service.rollback(bad.id, 'ada')).toThrow(/not valid JSON/);
    });

    test('agent approval file creation records config history attributed to the decider', async () => {
        const repo = createRepositories(db);
        const approval = repo.approvals.create({
            project: 'app',
            kind: 'agent',
            subject: 'agent:scout',
            payload: {
                name: 'scout',
                role: 'researcher',
                runner: 'mock',
                model: 'm1',
                instructions: 'Look around carefully.',
            },
        });
        const decisions = newApprovalDecisionService({
            db,
            repo,
            registry: newRegistry(),
        });
        const result = await decisions.decide(approval.id, { decision: 'approve', decidedBy: 'cli' });
        expect(result.effects.file).toBe('.akoso/agents/scout.md');
        expect(existsSync(join(repoPath, '.akoso', 'agents', 'scout.md'))).toBe(true);
        const entry = repo.configHistory.list({ project: 'app', target: 'agent' })[0];
        expect(entry).toMatchObject({
            project: 'app',
            target: 'agent',
            path: '.akoso/agents/scout.md',
            who: 'cli',
            previous: null,
            action: 'create agent scout',
        });
        expect(entry?.snapshot).toContain('role: researcher');
        expect(entry?.diff).toContain('+role: researcher');
        // The sync service also sees the new agent.
        expect(newAgentService({ agents: repo.agents }).get({ name: 'app', path: repoPath }, 'scout')?.role).toBe(
            'researcher'
        );
        void registerProject;
    });
});
