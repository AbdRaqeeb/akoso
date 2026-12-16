import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    defineRunner,
    newEventChannel,
    type RunnerEvent,
    type RunRequest,
    type RunResult,
    type Usage,
} from '@akoso/adapter-sdk';
import { initProject, loadProject, type ResolvedProject } from '@akoso/config';
import { type Database, openDb } from '@akoso/db';
import { runSync } from '@akoso/shared';
import markdownSource from '@akoso/source-markdown';
import {
    newEventBus,
    newIssueServiceFromDb,
    newRegistry,
    newSecretServiceFromDb,
    newTelemetry,
    type PipelineContext,
    runTask,
    syncSource,
    verifyTask,
} from '../src';

const PLAN = `# Plan

- [ ] **M1.1 Login form** — email and password
  - Accept: a user can sign in
`;

interface Captured {
    path: string;
    body: Record<string, unknown>;
}

interface FakeRunnerOptions {
    usage?: (role: string) => Usage;
    failMessage?: string;
}

function fakeRunner(id: string, options: FakeRunnerOptions = {}) {
    return defineRunner({
        id,
        displayName: id,
        capabilities: { resume: true, usage: true, streaming: true },
        checkEnv: async () => ({ ok: true, location: 'fake', problems: [] }),
        start(req: RunRequest) {
            const channel = newEventChannel<RunnerEvent>();
            const sessionId = req.resumeSession ?? `${id}-${randomUUID()}`;
            const role = String(req.role);
            const usage: Usage = options.usage?.(role) ?? {
                inputTokens: 100,
                outputTokens: 40,
                cacheTokens: 10,
                costUsd: 0.02,
                model: 'fake-model',
            };
            const result = (async (): Promise<RunResult> => {
                channel.push({ type: 'session', sessionId });
                channel.push({ type: 'usage', usage });
                if (options.failMessage) {
                    channel.push({ type: 'text', text: `about to fail: ${options.failMessage}` });
                    channel.push({ type: 'error', kind: 'other', message: options.failMessage });
                    channel.end();
                    return {
                        ok: false,
                        exitCode: 1,
                        finalText: '',
                        sessionId,
                        usage,
                        error: { kind: 'other', message: options.failMessage },
                    };
                }
                if (req.role === 'builder') {
                    writeFileSync(join(req.cwd, 'work.txt'), `built ${req.task} (round ${req.env.AKOSO_ROUND ?? 1})\n`);
                    runSync(['git', '-C', req.cwd, 'add', '.']);
                    runSync(['git', '-C', req.cwd, 'commit', '-m', `feat: ${req.task}`]);
                } else if (req.role === 'verifier') {
                    writeFileSync(join(req.artifactDir, 'verify.md'), `# Verify ${req.task}\n\nVerdict: PASS\n`);
                }
                channel.push({ type: 'text', text: `finished ${req.role}` });
                channel.end();
                return { ok: true, exitCode: 0, finalText: `finished ${req.role}`, sessionId, usage };
            })();
            return { events: channel, result, stop() {} };
        },
    });
}

function attrMap(attributes: { key: string; value: Record<string, unknown> }[] = []): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const { key, value } of attributes) {
        out[key] =
            value.stringValue ??
            value.boolValue ??
            value.doubleValue ??
            (value.intValue !== undefined ? Number(value.intValue) : undefined);
    }
    return out;
}

function spansFrom(requests: Captured[]): Record<string, unknown>[] {
    return requests
        .filter((r) => r.path === '/v1/traces')
        .flatMap((r) => (r.body.resourceSpans as { scopeSpans: { spans: Record<string, unknown>[] }[] }[]) ?? [])
        .flatMap((rs) => rs.scopeSpans ?? [])
        .flatMap((ss) => ss.spans ?? []);
}

function metricsFrom(requests: Captured[]): Record<string, unknown>[] {
    return requests
        .filter((r) => r.path === '/v1/metrics')
        .flatMap((r) => (r.body.resourceMetrics as { scopeMetrics: { metrics: Record<string, unknown>[] }[] }[]) ?? [])
        .flatMap((rm) => rm.scopeMetrics ?? [])
        .flatMap((sm) => sm.metrics ?? []);
}

function sh(cwd: string, ...args: string[]): string {
    const r = runSync(['git', '-C', cwd, ...args]);
    if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
}

let root: string;
let saved: NodeJS.ProcessEnv;
let db: Database;
let repo: string;
let project: ResolvedProject;
let ctx: PipelineContext;
let server: ReturnType<typeof Bun.serve>;
let endpoint: string;
let captured: Captured[];

beforeEach(async () => {
    captured = [];
    server = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch(request) {
            const path = new URL(request.url).pathname;
            return request
                .json()
                .then((body) => {
                    captured.push({ path, body: body as Record<string, unknown> });
                    return Response.json({});
                })
                .catch(() => new Response('bad', { status: 400 }));
        },
    });
    endpoint = `http://127.0.0.1:${server.port}`;

    root = mkdtempSync(join(tmpdir(), 'akoso-telemetry-'));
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
    writeFileSync(join(repo, 'docs', 'PLAN.md'), PLAN);
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-q', '-m', 'init');
    initProject(db, repo, 'app');
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-q', '-m', 'akoso config');

    project = loadProject(repo);
    project.tasks.source = 'markdown';
    project.tasks.file = 'docs/PLAN.md';
    project.tasks.id_regex = 'M\\d+\\.\\d+';
    for (const role of ['builder', 'verifier', 'researcher']) {
        project.agents[role] = { runner: 'fake', model: '', timeout_min: 1 };
    }
    project.commands.checks = ['test -f work.txt'];
    project.commands.setup = [];

    const registry = newRegistry();
    registry.registerRunner(fakeRunner('fake'));
    registry.registerSource(markdownSource);
    const bus = newEventBus();
    const telemetry = newTelemetry({
        endpoint,
        serviceVersion: 'test',
        logger: { debug() {}, warn() {} },
    });
    ctx = { db, registry, project, bus, runsRoot: join(root, 'runs'), telemetry };
    await syncSource(db, newIssueServiceFromDb({ DB: db }), 'app', markdownSource, {
        repo,
        options: { ...project.tasks },
    });
});

afterEach(() => {
    server.stop(true);
    db.close(true);
    process.env = saved;
    rmSync(root, { recursive: true, force: true });
});

describe('pipeline telemetry integration', () => {
    test('runTask with auto-merge exports one trace with run, session, check, integration and merge spans plus usage metrics', async () => {
        ctx.registry.registerRunner(
            fakeRunner('fake-usage', {
                usage: (role) =>
                    role === 'builder'
                        ? { inputTokens: 100, outputTokens: 40, cacheTokens: 10, costUsd: 0.02, model: 'fake-model' }
                        : { inputTokens: 50, outputTokens: 20, cacheTokens: 0, costUsd: 0.01, model: 'fake-model' },
            })
        );
        for (const role of ['builder', 'verifier']) {
            project.agents[role] = { runner: 'fake-usage', model: '', timeout_min: 1 };
        }

        const run = await runTask(ctx, 'M1.1', { autoMerge: true });
        expect(run.state).toBe('merged');

        const spans = spansFrom(captured) as {
            name: string;
            traceId: string;
            spanId: string;
            parentSpanId?: string;
            attributes: { key: string; value: Record<string, unknown> }[];
            status: { code: number };
            startTimeUnixNano: string;
            endTimeUnixNano: string;
        }[];
        const names = spans.map((span) => span.name);
        expect(names.filter((n) => n === 'akoso.run')).toHaveLength(1);
        expect(names.filter((n) => n === 'akoso.session')).toHaveLength(2);
        expect(names.filter((n) => n === 'akoso.check')).toHaveLength(1);
        expect(names.filter((n) => n === 'akoso.merge')).toHaveLength(1);
        expect(names).toContain('akoso.integration');

        const root = spans.find((span) => span.name === 'akoso.run');
        if (!root) throw new Error('missing root span');
        expect(root).toBeDefined();
        expect(root.traceId).toMatch(/^[0-9a-f]{32}$/);
        expect(attrMap(root?.attributes)).toMatchObject({
            'akoso.project': 'app',
            'akoso.task': 'M1.1',
            'akoso.run.id': run.id,
            'akoso.run.kind': 'task',
            'akoso.run.operation': 'run',
            'akoso.run.state': 'merged',
        });
        expect(root.status.code).toBe(1);

        const children = spans.filter((span) => span.name !== 'akoso.run');
        expect(children.length).toBeGreaterThanOrEqual(5);
        for (const span of children) {
            expect(span.traceId).toBe(root.traceId);
            expect(span.parentSpanId).toBe(root.spanId);
            expect(span.status.code).toBe(1);
            expect(BigInt(span.endTimeUnixNano)).toBeGreaterThanOrEqual(BigInt(span.startTimeUnixNano));
        }

        const sessions = spans.filter((span) => span.name === 'akoso.session');
        const builder = sessions.find((span) => attrMap(span.attributes)['akoso.agent.role'] === 'builder');
        const verifier = sessions.find((span) => attrMap(span.attributes)['akoso.agent.role'] === 'verifier');
        expect(attrMap(builder?.attributes)).toMatchObject({
            'akoso.project': 'app',
            'akoso.task': 'M1.1',
            'akoso.run.id': run.id,
            'akoso.agent.role': 'builder',
            'akoso.agent.name': 'builder',
            'akoso.runner': 'fake-usage',
            'akoso.model': 'fake-model',
            'akoso.outcome': 'ok',
            'akoso.exit_code': 0,
        });
        expect(attrMap(verifier?.attributes)).toMatchObject({
            'akoso.agent.role': 'verifier',
            'akoso.runner': 'fake-usage',
            'akoso.outcome': 'ok',
        });

        const check = spans.find((span) => span.name === 'akoso.check');
        expect(attrMap(check?.attributes)).toMatchObject({
            'akoso.project': 'app',
            'akoso.task': 'M1.1',
            'akoso.check.index': 1,
            'akoso.check.count': 1,
            'akoso.check.command': 'test -f work.txt',
            'akoso.check.state': 'pass',
            'akoso.check.exit_code': 0,
        });

        const merge = spans.find((span) => span.name === 'akoso.merge');
        expect(attrMap(merge?.attributes)).toMatchObject({
            'akoso.project': 'app',
            'akoso.task': 'M1.1',
            'akoso.run.id': run.id,
            'akoso.merge.state': 'merged',
            'akoso.merge.ticked': true,
            'akoso.merge.pushed': false,
            'akoso.run.state': 'merged',
        });

        const metrics = metricsFrom(captured) as {
            name: string;
            sum: {
                dataPoints: {
                    attributes: { key: string; value: Record<string, unknown> }[];
                    asInt?: string;
                    asDouble?: number;
                }[];
            };
        }[];
        expect(metrics.map((m) => m.name).sort()).toEqual([
            'akoso.cost.usd',
            'akoso.tokens.cache',
            'akoso.tokens.input',
            'akoso.tokens.output',
        ]);
        for (const metric of metrics) {
            expect(metric.sum.dataPoints).toHaveLength(2);
        }
        function point(name: string, role: string) {
            const metric = metrics.find((m) => m.name === name);
            return metric?.sum.dataPoints.find((p) => attrMap(p.attributes)['akoso.agent.role'] === role);
        }
        expect(point('akoso.tokens.input', 'builder')?.asInt).toBe('100');
        expect(point('akoso.tokens.output', 'builder')?.asInt).toBe('40');
        expect(point('akoso.tokens.cache', 'builder')?.asInt).toBe('10');
        expect(point('akoso.cost.usd', 'builder')?.asDouble).toBeCloseTo(0.02);
        expect(point('akoso.tokens.input', 'verifier')?.asInt).toBe('50');
        expect(point('akoso.tokens.output', 'verifier')?.asInt).toBe('20');
        expect(point('akoso.tokens.cache', 'verifier')?.asInt).toBe('0');
        expect(point('akoso.cost.usd', 'verifier')?.asDouble).toBeCloseTo(0.01);
        expect(attrMap(point('akoso.tokens.input', 'builder')?.attributes)).toMatchObject({
            'akoso.project': 'app',
            'akoso.task': 'M1.1',
            'akoso.run.id': run.id,
            'akoso.agent.role': 'builder',
            'akoso.agent.name': 'builder',
            'akoso.runner': 'fake-usage',
            'akoso.model': 'fake-model',
        });
    });

    test('verifyTask exports a verify trace with its own verifier session span', async () => {
        const built = await runTask(ctx, 'M1.1', { stopAfterChecks: true });
        expect(built.state).toBe('built');
        captured = [];

        const verified = await verifyTask(ctx, 'M1.1');
        expect(verified.state).toBe('passed');

        const spans = spansFrom(captured) as {
            name: string;
            traceId: string;
            spanId: string;
            parentSpanId?: string;
            attributes: { key: string; value: Record<string, unknown> }[];
            status: { code: number };
        }[];
        const root = spans.find((span) => span.name === 'akoso.verify');
        expect(root).toBeDefined();
        expect(attrMap(root?.attributes)).toMatchObject({
            'akoso.project': 'app',
            'akoso.task': 'M1.1',
            'akoso.run.id': verified.id,
            'akoso.run.operation': 'verify',
            'akoso.run.state': 'passed',
            'akoso.verdict': 'PASS',
        });
        expect(root?.status.code).toBe(1);
        const session = spans.find((span) => span.name === 'akoso.session');
        expect(attrMap(session?.attributes)).toMatchObject({
            'akoso.agent.role': 'verifier',
            'akoso.runner': 'fake',
            'akoso.outcome': 'ok',
        });
        expect(session?.traceId).toBe(root?.traceId);
        expect(session?.parentSpanId).toBe(root?.spanId);
        expect(session?.status.code).toBe(1);
    });

    test('a failing check marks the check and run spans as ERROR', async () => {
        project.commands.checks = ['test -f missing-file.txt'];
        const run = await runTask(ctx, 'M1.1', { maxFixRounds: 0, stopAfterChecks: true });
        expect(run.state).toBe('needs-human');

        const spans = spansFrom(captured) as {
            name: string;
            attributes: { key: string; value: Record<string, unknown> }[];
            status: { code: number };
        }[];
        const root = spans.find((span) => span.name === 'akoso.run');
        expect(root?.status.code).toBe(2);
        expect(attrMap(root?.attributes)['akoso.run.state']).toBe('needs-human');
        const check = spans.find((span) => span.name === 'akoso.check');
        expect(check?.status.code).toBe(2);
        expect(attrMap(check?.attributes)).toMatchObject({
            'akoso.check.command': 'test -f missing-file.txt',
            'akoso.check.state': 'fail',
            'akoso.check.exit_code': 1,
        });
    });

    test('secret values never reach the collector even in runner output or error messages', async () => {
        const SECRET = 's3cr3t-Token-123';
        await newSecretServiceFromDb({ DB: db }).set({ project: 'app', name: 'API_KEY', value: SECRET });
        ctx.registry.registerRunner(fakeRunner('fake-fail', { failMessage: `bad token ${SECRET}` }));
        project.agents.builder = { runner: 'fake-fail', model: '', timeout_min: 1 };

        const run = await runTask(ctx, 'M1.1');
        expect(run.state).toBe('failed');
        const payload = JSON.stringify(captured);
        expect(payload).toContain('/v1/traces');
        expect(payload).not.toContain(SECRET);
        expect(payload).toContain('***');

        const spans = spansFrom(captured) as {
            name: string;
            attributes: { key: string; value: Record<string, unknown> }[];
            status: { code: number; message?: string };
        }[];
        const session = spans.find((span) => span.name === 'akoso.session');
        expect(session?.status.code).toBe(2);
        expect(session?.status.message).toContain('***');
        expect(session?.status.message).not.toContain(SECRET);
    });
});
