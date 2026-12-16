import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunRequest } from '@akoso/adapter-sdk';
import {
    formatAgentFile,
    initProject,
    loadProject,
    type ResolvedProject,
    registerProject,
    updateAgentFileSpec,
} from '@akoso/config';
import { type Database, openDb } from '@akoso/db';
import mockRunner from '@akoso/runner-mock';
import { runSync } from '@akoso/shared';
import markdownSource from '@akoso/source-markdown';
import {
    newAgentRepository,
    newAgentService,
    newEventBus,
    newIssueServiceFromDb,
    newRegistry,
    newSecretServiceFromDb,
    type PipelineContext,
    runTask,
    syncSource,
} from '../src';

let root: string;
let saved: NodeJS.ProcessEnv;
let db: Database;
let repo: string;

function sh(cwd: string, ...args: string[]) {
    const result = runSync(['git', '-C', cwd, ...args]);
    if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
}

function makeRepo(name: string, files: Record<string, string> = {}): string {
    const path = join(root, name);
    mkdirSync(path, { recursive: true });
    sh(root, 'init', '-q', '-b', 'main', path);
    sh(path, 'config', 'user.email', 't@example.com');
    sh(path, 'config', 'user.name', 't');
    for (const [rel, text] of Object.entries({ 'README.md': '# app\n', ...files })) {
        const full = join(path, rel);
        mkdirSync(join(full, '..'), { recursive: true });
        writeFileSync(full, text);
    }
    sh(path, 'add', '.');
    sh(path, 'commit', '-q', '-m', 'init');
    return path;
}

function writeAgent(repoPath: string, name: string, input: Parameters<typeof formatAgentFile>[0]): void {
    mkdirSync(join(repoPath, '.akoso', 'agents'), { recursive: true });
    writeFileSync(join(repoPath, '.akoso', 'agents', `${name}.md`), formatAgentFile(input));
}

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-agents-'));
    saved = { ...process.env };
    process.env.XDG_CONFIG_HOME = join(root, 'config');
    process.env.XDG_DATA_HOME = join(root, 'data');
    process.env.LOCALAPPDATA = join(root, 'local');
    db = openDb(join(root, 'a.db'));
    repo = makeRepo('app');
    initProject(db, repo, 'app');
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-q', '-m', 'akoso config');
});

afterEach(() => {
    db.close(true);
    process.env = saved;
    rmSync(root, { recursive: true, force: true });
});

const scope = () => ({ name: 'app', path: repo });
const service = () => newAgentService({ agents: newAgentRepository({ DB: db }) });

describe('agent sync service', () => {
    test('syncs default files, preserves paused across edits, and removes deleted agents', () => {
        const agents = service();
        const initial = agents.list(scope());
        expect(initial.map((a) => a.name)).toEqual(['builder', 'lead', 'researcher', 'verifier']);
        expect(initial.find((a) => a.name === 'builder')).toMatchObject({
            role: 'builder',
            runner: 'claude',
            timeoutMin: 60,
            paused: false,
            source: 'file',
        });

        const paused = agents.setPaused(scope(), 'builder', true);
        expect(paused.paused).toBe(true);
        // Syncing the same files again is a no-op and keeps paused.
        const again = agents.sync(scope());
        expect(again.find((a) => a.name === 'builder')?.paused).toBe(true);

        writeAgent(repo, 'builder', {
            role: 'builder',
            runner: 'mock',
            model: 'file-model',
            skills: ['tests'],
            manager: 'lead',
            timeout_min: 12,
            instructions: 'Updated instructions.',
        });
        const updated = agents.list(scope()).find((a) => a.name === 'builder');
        expect(updated).toMatchObject({
            runner: 'mock',
            model: 'file-model',
            skills: ['tests'],
            manager: 'lead',
            timeoutMin: 12,
            instructions: 'Updated instructions.',
            paused: true,
            source: 'file',
        });

        writeAgent(repo, 'reviewer', {
            role: 'verifier',
            runner: 'mock',
            model: '',
            skills: [],
            manager: null,
            timeout_min: 20,
            instructions: 'Review.',
        });
        expect(agents.list(scope()).map((a) => a.name)).toContain('reviewer');
        rmSync(join(repo, '.akoso', 'agents', 'reviewer.md'));
        expect(agents.list(scope()).map((a) => a.name)).not.toContain('reviewer');

        expect(() => agents.setPaused(scope(), 'ghost', true)).toThrow(/no agent ghost/);
    });

    test('syncs heartbeat and wake_on fields from agent files and defaults them off', () => {
        writeAgent(repo, 'scout', {
            role: 'researcher',
            runner: 'mock',
            model: '',
            skills: [],
            manager: null,
            timeout_min: 10,
            heartbeat_min: 15,
            wake_triggers: ['assigned', 'commented'],
            instructions: 'Watch.',
        });
        const agents = service();
        const scout = agents.get(scope(), 'scout');
        expect(scout).toMatchObject({
            name: 'scout',
            heartbeatMin: 15,
            wakeTriggers: ['assigned', 'commented'],
            lastHeartbeatAt: null,
            lastWakeAt: null,
            lastCommentId: 0,
            lastApprovalId: 0,
            lastAssignedIds: [],
        });
        expect(agents.get(scope(), 'builder')).toMatchObject({ heartbeatMin: 0, wakeTriggers: [] });
        expect(agents.get(scope(), 'scout')?.heartbeatMin).toBe(15);
    });

    test('syncs per-agent mcp servers and clears them when removed', () => {
        writeAgent(repo, 'scout', {
            role: 'researcher',
            runner: 'mock',
            model: '',
            skills: [],
            manager: null,
            timeout_min: 10,
            mcp: {
                github: {
                    command: 'npx',
                    args: ['-y', '@modelcontextprotocol/server-github'],
                    env: { GITHUB_TOKEN: `\${secret:GITHUB_TOKEN}` },
                },
            },
            instructions: 'Use github tools.',
        });
        const agents = service();
        const scout = agents.get(scope(), 'scout');
        expect(scout?.mcp).toEqual({
            github: {
                command: 'npx',
                args: ['-y', '@modelcontextprotocol/server-github'],
                env: { GITHUB_TOKEN: `\${secret:GITHUB_TOKEN}` },
            },
        });
        expect(agents.get(scope(), 'builder')?.mcp).toEqual({});
        // The raw database column defaults to valid JSON for older rows.
        const row = db.query("SELECT mcp FROM agents WHERE project = 'app' AND name = 'scout'").get() as {
            mcp: string;
        };
        expect(JSON.parse(row.mcp)).toEqual(scout?.mcp as unknown);

        writeAgent(repo, 'scout', {
            role: 'researcher',
            runner: 'mock',
            model: '',
            skills: [],
            manager: null,
            timeout_min: 10,
            instructions: 'No tools.',
        });
        expect(agents.get(scope(), 'scout')?.mcp).toEqual({});

        writeAgent(repo, 'builder', {
            role: 'builder',
            runner: 'mock',
            model: '',
            skills: [],
            manager: null,
            timeout_min: 10,
            mcp: { docs: { command: 'docs-mcp' } },
            instructions: 'Keep mcp.',
        });
        updateAgentFileSpec(repo, 'builder', { timeout_min: 20 });
        expect(agents.get(scope(), 'builder')).toMatchObject({
            timeoutMin: 20,
            mcp: { docs: { command: 'docs-mcp' } },
        });
    });

    test('legacy config agents still appear and files take precedence', () => {
        const legacy = makeRepo('legacy', {
            '.akoso/config.json': JSON.stringify({
                project: 'legacy',
                base_branch: 'main',
                agents: {
                    builder: { runner: 'mock', model: 'cfg-model', timeout_min: 30 },
                    verifier: { runner: 'claude', model: '', timeout_min: 40 },
                },
            }),
        });
        registerProject(db, legacy, 'legacy');
        const agents = service();
        const ref = { name: 'legacy', path: legacy };
        const before = agents.list(ref);
        expect(before.find((a) => a.name === 'builder')).toMatchObject({
            role: 'builder',
            runner: 'mock',
            model: 'cfg-model',
            timeoutMin: 30,
            source: 'config',
            instructions: '',
        });
        expect(agents.forRole(ref, 'builder')?.name).toBe('builder');
        expect(before.find((a) => a.name === 'builder')?.mcp).toEqual({});

        writeAgent(legacy, 'builder', {
            role: 'builder',
            runner: 'mock',
            model: 'file-model',
            skills: [],
            manager: null,
            timeout_min: 11,
            instructions: 'File wins.',
        });
        const after = agents.list(ref);
        const builders = after.filter((a) => a.role === 'builder');
        expect(builders).toHaveLength(1);
        expect(builders[0]).toMatchObject({
            name: 'builder',
            model: 'file-model',
            timeoutMin: 11,
            source: 'file',
            instructions: 'File wins.',
        });
        expect(after.some((a) => a.name === 'verifier' && a.source === 'config')).toBe(true);
    });
});

describe('pipeline named agent usage', () => {
    test("uses the assignee's runner, model, timeout and instructions for the builder role", async () => {
        await newSecretServiceFromDb({ DB: db }).set({
            project: 'app',
            name: 'SPECIAL_TOKEN',
            value: 'special-secret-77',
        });
        writeAgent(repo, 'builder', {
            role: 'builder',
            runner: 'mock',
            model: '',
            skills: [],
            manager: null,
            timeout_min: 1,
            instructions: 'Default builder instructions.',
        });
        writeAgent(repo, 'verifier', {
            role: 'verifier',
            runner: 'mock',
            model: '',
            skills: [],
            manager: null,
            timeout_min: 1,
            instructions: 'Verify every acceptance criterion carefully.',
        });
        writeAgent(repo, 'researcher', {
            role: 'researcher',
            runner: 'mock',
            model: '',
            skills: [],
            manager: null,
            timeout_min: 1,
            instructions: '',
        });
        writeAgent(repo, 'special', {
            role: 'builder',
            runner: 'recording',
            model: 'special-model',
            skills: [],
            manager: null,
            timeout_min: 2,
            mcp: {
                github: {
                    command: 'npx',
                    args: ['-y', 'server', `\${secret:SPECIAL_TOKEN}`],
                    env: { TOKEN: `\${secret:SPECIAL_TOKEN}` },
                },
            },
            instructions: 'Use the special checklist.',
        });
        mkdirSync(join(repo, 'docs'), { recursive: true });
        writeFileSync(join(repo, 'docs', 'PLAN.md'), '- [ ] **M1.1 Login** — sign in\n');
        sh(repo, 'add', '-A');
        sh(repo, 'commit', '-q', '-m', 'agents and plan');

        const project: ResolvedProject = loadProject(repo);
        project.tasks.source = 'markdown';
        project.tasks.file = 'docs/PLAN.md';
        project.tasks.id_regex = 'M\\d+\\.\\d+';
        project.commands.checks = ['test -f README.md'];
        project.commands.setup = [];

        const requests: RunRequest[] = [];
        const registry = newRegistry();
        const spy = (req: RunRequest) => {
            requests.push(req);
            return mockRunner.start(req);
        };
        registry.registerRunner({ ...mockRunner, id: 'mock', start: spy } as typeof mockRunner);
        registry.registerRunner({ ...mockRunner, id: 'recording', start: spy } as typeof mockRunner);
        registry.registerSource(markdownSource);
        const ctx: PipelineContext = {
            db,
            registry,
            project,
            bus: newEventBus(),
            runsRoot: join(root, 'runs'),
        };
        const issues = newIssueServiceFromDb({ DB: db });
        await syncSource(db, issues, 'app', markdownSource, { repo, options: { ...project.tasks } });
        issues.update('app', 'M1.1', { assignee: 'special' });

        const run = await runTask(ctx, 'M1.1');
        expect(run.state).toBe('passed');
        const builder = requests.find((r) => r.role === 'builder');
        expect(builder).toBeDefined();
        expect(builder?.model).toBe('special-model');
        expect(builder?.timeoutMs).toBe(2 * 60_000);
        expect(builder?.prompt).toContain('Use the special checklist.');
        expect(builder?.prompt).not.toContain('Default builder instructions.');
        expect(builder?.mcp).toEqual({
            github: {
                command: 'npx',
                args: ['-y', 'server', 'special-secret-77'],
                env: { TOKEN: 'special-secret-77' },
            },
        });
        const verifier = requests.find((r) => r.role === 'verifier');
        expect(verifier?.prompt).toContain('Verify every acceptance criterion carefully.');
    });
});
