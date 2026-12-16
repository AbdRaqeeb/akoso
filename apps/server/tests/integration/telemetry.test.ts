import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerProject } from '@akoso/config';
import { newRegistry, newTelemetry, type Telemetry } from '@akoso/core';
import { runSync } from '@akoso/shared';
import mockRunner from '../../../../adapters/runners/mock/src/index';
import { newTestServer, TEST_ADMIN } from '../utils/server';

let server: Awaited<ReturnType<typeof newTestServer>>;
let collector: ReturnType<typeof Bun.serve>;
let captured: { path: string; body: Record<string, unknown> }[];
let telemetry: Telemetry;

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
        commands: {
            setup: [],
            checks: ['test -f README.md'],
            pre_merge: [],
            check_timeout_min: 1,
            setup_timeout_min: 1,
        },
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
        if (Date.now() > deadline) throw new Error('timed out waiting for span');
        await Bun.sleep(10);
    }
}

function allSpans(): Record<string, unknown>[] {
    return captured
        .filter((r) => r.path === '/v1/traces')
        .flatMap((r) => (r.body.resourceSpans as { scopeSpans: { spans: Record<string, unknown>[] }[] }[]) ?? [])
        .flatMap((rs) => rs.scopeSpans ?? [])
        .flatMap((ss) => ss.spans ?? []);
}

beforeEach(async () => {
    captured = [];
    collector = Bun.serve({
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
    telemetry = newTelemetry({
        endpoint: `http://127.0.0.1:${collector.port}`,
        logger: { debug() {}, warn() {} },
    });
    const registry = newRegistry();
    registry.registerRunner(mockRunner);
    server = await newTestServer({ registry, telemetry });
    addRepo('alpha');
});

afterEach(() => {
    collector.stop(true);
    server.close();
    rmSync(server.dir, { recursive: true, force: true });
});

describe('server telemetry wiring', () => {
    test('issue run action exports run, session and check spans through the app telemetry instance', async () => {
        const cookie = await server.login(TEST_ADMIN.email, TEST_ADMIN.password);
        const created = await server.call(
            'POST',
            '/api/projects/alpha/issues',
            { title: 'Telemetry run' },
            { headers: { cookie } }
        );
        expect(created.status).toBe(201);
        const key = String(created.body.data.key);

        const started = await server.call(
            'POST',
            `/api/projects/alpha/issues/${key}/run`,
            { action: 'run' },
            { headers: { cookie } }
        );
        expect(started.status).toBe(202);

        await waitUntil(() => allSpans().some((span) => span.name === 'akoso.run'));
        const spans = allSpans();
        const attrsOf = (span: Record<string, unknown>) => {
            const out: Record<string, unknown> = {};
            for (const { key: k, value } of (span.attributes as { key: string; value: Record<string, unknown> }[]) ??
                []) {
                out[k] =
                    value.stringValue ??
                    value.boolValue ??
                    value.doubleValue ??
                    (value.intValue !== undefined ? Number(value.intValue) : undefined);
            }
            return out;
        };
        const root = spans.find((span) => span.name === 'akoso.run');
        expect(root).toBeDefined();
        expect(attrsOf(root as Record<string, unknown>)).toMatchObject({
            'akoso.project': 'alpha',
            'akoso.task': key,
            'akoso.run.operation': 'run',
            'akoso.run.state': 'passed',
        });
        expect(spans.some((span) => span.name === 'akoso.session')).toBe(true);
        expect(spans.some((span) => span.name === 'akoso.check')).toBe(true);
        expect(existsSync(join(server.dir, 'repos', 'alpha', 'README.md'))).toBe(true);
    });
});
