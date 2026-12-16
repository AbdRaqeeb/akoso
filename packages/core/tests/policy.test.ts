import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatAgentFile, initProject, loadProject, type ResolvedProject } from '@akoso/config';
import { type Database, openDb } from '@akoso/db';
import mockRunner from '@akoso/runner-mock';
import { runSync } from '@akoso/shared';
import markdownSource from '@akoso/source-markdown';
import {
    newEventBus,
    newIssueServiceFromDb,
    newRegistry,
    type PipelineContext,
    runTask,
    selectPolicyStages,
    verifyTask,
} from '../src';

interface RunCall {
    role: string;
    stage: string;
    label: string;
    round: string;
    prompt: string;
}

let root: string;
let saved: NodeJS.ProcessEnv;
let db: Database;
let repo: string;
let project: ResolvedProject;
let ctx: PipelineContext;
let calls: RunCall[];

function sh(cwd: string, ...args: string[]) {
    const result = runSync(['git', '-C', cwd, ...args]);
    if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
}

function writeAgent(name: string, role: string, instructions: string): void {
    mkdirSync(join(repo, '.akoso', 'agents'), { recursive: true });
    writeFileSync(
        join(repo, '.akoso', 'agents', `${name}.md`),
        formatAgentFile({
            role,
            runner: 'recording',
            model: '',
            skills: [],
            manager: null,
            timeout_min: 2,
            instructions,
        })
    );
}

function makeIssue(key: string, labels: string[]): void {
    newIssueServiceFromDb({ DB: db }).create({
        project: 'app',
        key,
        title: `Task ${key}`,
        body: 'Make the change and add tests.',
        labels,
        status: 'todo',
    });
}

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-policy-'));
    saved = { ...process.env };
    process.env.XDG_CONFIG_HOME = join(root, 'config');
    process.env.XDG_DATA_HOME = join(root, 'data');
    process.env.LOCALAPPDATA = join(root, 'local');
    delete process.env.AKOSO_MOCK_FAIL_FIRST;
    delete process.env.AKOSO_MOCK_FAIL_STAGE;
    delete process.env.AKOSO_MOCK_DELAY;
    delete process.env.AKOSO_MOCK_ASK;
    db = openDb(join(root, 'a.db'));

    repo = join(root, 'app');
    mkdirSync(join(repo, 'docs'), { recursive: true });
    sh(root, 'init', '-q', '-b', 'main', repo);
    sh(repo, 'config', 'user.email', 't@example.com');
    sh(repo, 'config', 'user.name', 't');
    writeFileSync(join(repo, 'README.md'), '# app\n');
    writeFileSync(join(repo, 'docs', 'PLAN.md'), '- [ ] **M1.1 First** — go\n');
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-q', '-m', 'init');
    initProject(db, repo, 'app');
    writeAgent('builder', 'builder', 'Build carefully.');
    writeAgent('verifier', 'verifier', 'Verify everything.');
    writeAgent('security-reviewer', 'verifier', 'Check security carefully.');
    writeAgent('researcher', 'researcher', 'Research carefully.');
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-q', '-m', 'agents');

    project = loadProject(repo);
    project.tasks.source = 'native';
    project.tasks.file = '';
    project.commands.checks = ['test -f README.md'];
    project.commands.setup = [];
    project.limits.auto_merge = false;
    project.limits.fix_rounds = 1;
    for (const role of ['builder', 'verifier', 'researcher']) {
        project.agents[role] = { runner: 'recording', model: '', timeout_min: 1 };
    }
    calls = [];
    const registry = newRegistry();
    registry.registerRunner({
        ...mockRunner,
        id: 'recording',
        start: (req) => {
            calls.push({
                role: String(req.role),
                stage: req.env.AKOSO_STAGE ?? '',
                label: req.env.AKOSO_POLICY_LABEL ?? '',
                round: req.env.AKOSO_ROUND ?? '',
                prompt: req.prompt,
            });
            return mockRunner.start(req);
        },
    } as typeof mockRunner);
    registry.registerSource(markdownSource);
    ctx = { db, registry, project, bus: newEventBus(), runsRoot: join(root, 'runs') };
});

afterEach(() => {
    db.close(true);
    process.env = saved;
    rmSync(root, { recursive: true, force: true });
});

describe('execution policy selection', () => {
    test('selects stages from matching labels sorted and deduplicated; empty list skips', () => {
        const policy = {
            security: ['verifier', 'security-reviewer'],
            docs: [],
            both: ['security-reviewer', 'extra'],
        };
        expect(selectPolicyStages(policy, ['feature'])).toEqual({ matchedLabels: [], stages: [], skip: false });
        expect(selectPolicyStages(policy, ['security'])).toEqual({
            matchedLabels: ['security'],
            stages: [
                { name: 'verifier', label: 'security' },
                { name: 'security-reviewer', label: 'security' },
            ],
            skip: false,
        });
        expect(selectPolicyStages(policy, ['both', 'security'])).toEqual({
            matchedLabels: ['both', 'security'],
            stages: [
                { name: 'security-reviewer', label: 'both' },
                { name: 'extra', label: 'both' },
                { name: 'verifier', label: 'security' },
            ],
            skip: false,
        });
        expect(selectPolicyStages(policy, ['docs'])).toEqual({ matchedLabels: ['docs'], stages: [], skip: true });
        expect(selectPolicyStages(policy, ['docs', 'security']).stages.map((stage) => stage.name)).toEqual([
            'verifier',
            'security-reviewer',
        ]);
    });
});

describe('policy review stages in the pipeline', () => {
    test('runs named stages in order after the builder and writes verify-style files', async () => {
        project.policy = { security: ['verifier', 'security-reviewer'], docs: [] };
        makeIssue('P-1', ['security']);

        const run = await runTask(ctx, 'P-1');

        expect(run.state).toBe('passed');
        expect(calls.map((call) => call.role)).toEqual(['builder', 'verifier', 'security-reviewer']);
        const stages = calls.filter((call) => call.stage);
        expect(stages.map((call) => [call.stage, call.label, call.round])).toEqual([
            ['verifier', 'security', '1'],
            ['security-reviewer', 'security', '1'],
        ]);
        expect(stages[0]?.prompt).toContain('You are the **verifier** review stage');
        expect(stages[0]?.prompt).toContain('label **security**');
        expect(stages[0]?.prompt).toContain('Verify everything.');
        expect(stages[1]?.prompt).toContain('You are the **security-reviewer** review stage');
        expect(stages[1]?.prompt).toContain('Check security carefully.');
        expect(stages[1]?.prompt).toContain('Write exactly this file');

        const dir = run.artifactDir as string;
        expect(existsSync(join(dir, 'verify.md'))).toBe(true);
        expect(existsSync(join(dir, 'verify-security-reviewer.md'))).toBe(true);
        expect(readFileSync(join(dir, 'verify.md'), 'utf8')).toContain('Verdict: PASS');
        expect(readFileSync(join(dir, 'verify-security-reviewer.md'), 'utf8')).toContain(
            'Verify P-1 — security-reviewer'
        );
        expect(run.data).toMatchObject({
            verdict: 'PASS',
            verification: 'stages',
            policy_labels: ['security'],
        });
        expect((run.data.verify_stages as { name: string; verdict: string }[]).map((stage) => stage.name)).toEqual([
            'verifier',
            'security-reviewer',
        ]);
    });

    test('a failing stage sends the run back to the builder, then passes on the next round', async () => {
        project.policy = { security: ['verifier', 'security-reviewer'] };
        project.limits.fix_rounds = 1;
        makeIssue('P-1', ['security']);
        process.env.AKOSO_MOCK_FAIL_STAGE = 'security-reviewer';

        const run = await runTask(ctx, 'P-1', { maxFixRounds: 1 });

        expect(run.state).toBe('passed');
        expect(run.data.round).toBe(2);
        const builders = calls.filter((call) => call.role === 'builder');
        expect(builders).toHaveLength(2);
        expect(builders[1]?.prompt).toContain('Review stage "security-reviewer" (label "security") failed');
        expect(builders[1]?.prompt).toContain('mock failure for the fix loop (security-reviewer)');
        const security = calls.filter((call) => call.stage === 'security-reviewer');
        expect(security.map((call) => call.round)).toEqual(['1', '2']);
        const runStages = run.data.verify_stages as { name: string; verdict: string }[];
        expect(runStages.map((stage) => [stage.name, stage.verdict])).toEqual([
            ['verifier', 'PASS'],
            ['security-reviewer', 'PASS'],
        ]);
    });

    test('a persistent stage failure ends in needs-human with the failed stage findings', async () => {
        project.policy = { security: ['verifier', 'security-reviewer'] };
        makeIssue('P-1', ['security']);
        process.env.AKOSO_MOCK_FAIL_STAGE = 'security-reviewer';

        const run = await runTask(ctx, 'P-1', { maxFixRounds: 0 });

        expect(run.state).toBe('needs-human');
        expect(run.data.verdict).toBe('FAIL');
        expect(String(run.data.issues)).toContain('Review stage "security-reviewer" (label "security") failed');
        expect(String(run.data.issues)).toContain('mock failure for the fix loop (security-reviewer)');
        expect(calls.filter((call) => call.stage).map((call) => call.stage)).toEqual(['verifier', 'security-reviewer']);
        expect(newIssueServiceFromDb({ DB: db }).require('app', 'P-1').status).toBe('blocked');
    });

    test('an empty policy list skips verification entirely', async () => {
        project.policy = { security: ['verifier', 'security-reviewer'], docs: [] };
        makeIssue('P-1', ['docs']);

        const run = await runTask(ctx, 'P-1');

        expect(run.state).toBe('passed');
        expect(calls.map((call) => call.role)).toEqual(['builder']);
        expect(run.data).toMatchObject({
            verdict: 'PASS',
            verification: 'skipped',
            policy_labels: ['docs'],
            verify_stages: [],
        });
        const dir = run.artifactDir as string;
        expect(readFileSync(join(dir, 'verify.md'), 'utf8')).toContain('Skipped by execution policy');
        expect(existsSync(join(dir, 'verify-security-reviewer.md'))).toBe(false);
    });

    test('an issue without a matching policy label keeps the default verifier flow', async () => {
        project.policy = { security: ['verifier', 'security-reviewer'] };
        makeIssue('P-1', ['feature']);

        const run = await runTask(ctx, 'P-1');

        expect(run.state).toBe('passed');
        expect(calls.map((call) => call.role)).toEqual(['builder', 'verifier']);
        expect(calls.filter((call) => call.stage)).toHaveLength(0);
        expect(run.data).toMatchObject({ verdict: 'PASS', verification: 'default', policy_labels: [] });
        const dir = run.artifactDir as string;
        expect(existsSync(join(dir, 'verify.md'))).toBe(true);
        expect(existsSync(join(dir, 'verify-security-reviewer.md'))).toBe(false);
    });

    test('an unknown stage agent fails the run with a clear error', async () => {
        project.policy = { security: ['ghost-reviewer'] };
        makeIssue('P-1', ['security']);

        const run = await runTask(ctx, 'P-1');

        expect(run.state).toBe('failed');
        expect(String(run.data.error)).toContain('unknown agent "ghost-reviewer"');
        expect(String(run.data.error)).toContain('label "security"');
        expect(calls.map((call) => call.role)).toEqual(['builder']);
        expect(newIssueServiceFromDb({ DB: db }).require('app', 'P-1').status).toBe('blocked');
    });

    test('verifyTask applies the same policy stages to a built run', async () => {
        project.policy = { security: ['verifier', 'security-reviewer'] };
        makeIssue('P-1', ['security']);

        const built = await runTask(ctx, 'P-1', { stopAfterChecks: true });
        expect(built.state).toBe('built');
        expect(calls.map((call) => call.role)).toEqual(['builder']);
        calls.splice(0);

        const verified = await verifyTask(ctx, 'P-1');

        expect(verified.id).toBe(built.id);
        expect(verified.state).toBe('passed');
        expect(calls.map((call) => [call.role, call.stage])).toEqual([
            ['verifier', 'verifier'],
            ['security-reviewer', 'security-reviewer'],
        ]);
        const dir = verified.artifactDir as string;
        expect(existsSync(join(dir, 'verify.md'))).toBe(true);
        expect(existsSync(join(dir, 'verify-security-reviewer.md'))).toBe(true);
        expect(verified.data).toMatchObject({ verdict: 'PASS', verification: 'stages', policy_labels: ['security'] });
    });
});
