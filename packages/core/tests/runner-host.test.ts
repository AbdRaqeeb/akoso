import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type CliRunner, defineCliRunner, type RunnerEvent, type RunRequest } from '@akoso/adapter-sdk';
import { type Database, openDb } from '@akoso/db';
import claude from '@akoso/runner-claude';
import { nowIso } from '@akoso/shared';
import { classifyOutput, newRunRepository, readEvents, runAgentSession, startRun } from '../src';

let dir: string;
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'akoso-host-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A Claude-shaped adapter whose command is a shell script instead of the real CLI. */
function fakeClaude(script: string): CliRunner {
    const file = join(dir, 'fake.sh');
    writeFileSync(file, script);
    return defineCliRunner({ ...claude, id: 'fake-claude', command: () => ({ bin: 'bash', args: [file] }) });
}

const J = (o: unknown) => `echo '${JSON.stringify(o)}'`;
const STREAM = [
    J({ type: 'system', subtype: 'init', session_id: 'sess-1', model: 'm' }),
    J({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: 'a.ts' } }] } }),
    'echo "plain stderr line" >&2',
    J({
        type: 'result',
        is_error: false,
        result: 'All done',
        total_cost_usd: 0.5,
        usage: { input_tokens: 7, output_tokens: 9 },
    }),
].join('\n');

const request = (over: Partial<RunRequest> = {}): RunRequest => ({
    role: 'builder',
    prompt: 'go',
    cwd: dir,
    artifactDir: join(dir, 'run'),
    extraDirs: [],
    timeoutMs: 20_000,
    env: {},
    project: 'p',
    task: 'T-1',
    runId: 1,
    ...over,
});

async function collect(handle: ReturnType<typeof startRun>) {
    const events: RunnerEvent[] = [];
    for await (const e of handle.events) events.push(e);
    return { events, result: await handle.result };
}

describe('runner host', () => {
    test('streams events, totals usage, keeps the raw log', async () => {
        const { events, result } = await collect(startRun(fakeClaude(STREAM), request(), { login: false }));
        expect(result).toMatchObject({ ok: true, exitCode: 0, finalText: 'All done', sessionId: 'sess-1' });
        expect(result.usage).toMatchObject({ inputTokens: 7, outputTokens: 9, costUsd: 0.5 });
        // stderr is a separate pipe: its line may land anywhere among stdout's.
        expect(events.filter((e) => e.type !== 'log').map((e) => e.type)).toEqual([
            'session',
            'tool_call',
            'usage',
            'text',
        ]);
        expect(events).toContainEqual({ type: 'log', text: 'plain stderr line' });
        const log = readFileSync(join(dir, 'run', 'builder.log'), 'utf8');
        expect(log).toContain('plain stderr line');
        expect(log).toContain('"type":"result"');
    });

    test('sources the env script before starting', async () => {
        writeFileSync(join(dir, 'env.sh'), 'GREETING=hello-from-env\n');
        const adapter = fakeClaude(`echo "$GREETING"`);
        const { events } = await collect(startRun(adapter, request(), { envScript: 'env.sh', login: false }));
        expect(events).toContainEqual({ type: 'log', text: 'hello-from-env' });
    });

    test('a failed exit is classified from the output', async () => {
        const { result } = await collect(
            startRun(fakeClaude('echo "Error: 429 Too Many Requests" >&2; exit 1'), request(), { login: false })
        );
        expect(result.ok).toBe(false);
        expect(result.error?.kind).toBe('rate_limit');
        const reported = await collect(
            startRun(
                fakeClaude(`${J({ type: 'result', is_error: true, result: 'Claude usage limit reached' })}; exit 1`),
                request(),
                {
                    login: false,
                }
            )
        );
        expect(reported.result.error).toMatchObject({ kind: 'quota' });
    });

    test('timeout and stop kill the process tree', async () => {
        const slow = fakeClaude('sleep 30 & wait');
        const timed = await collect(startRun(slow, request({ timeoutMs: 400 }), { login: false }));
        expect(timed.result).toMatchObject({ ok: false, exitCode: -9, error: { kind: 'timeout' } });

        const controller = new AbortController();
        const handle = startRun(slow, request({ signal: controller.signal }), { login: false });
        setTimeout(() => controller.abort(), 300);
        const stopped = await collect(handle);
        expect(stopped.result).toMatchObject({ ok: false, error: { kind: 'stopped' } });
    });

    test('a missing program says so', async () => {
        const missing = defineCliRunner({
            ...claude,
            id: 'nope',
            command: () => ({ bin: 'akoso-no-such-cli', args: [] }),
        });
        const { result } = await collect(startRun(missing, request(), { login: false }));
        expect(result.ok).toBe(false);
        expect(result.exitCode).toBe(127);
        expect(result.error?.kind).toBe('missing_cli');
        expect(result.error?.message).toContain('could not be started');
    });

    test('classifyOutput', () => {
        expect(classifyOutput('...\nError: insufficient credits on account\n')?.kind).toBe('quota');
        expect(classifyOutput('getaddrinfo ENOTFOUND api.example.com')?.kind).toBe('network');
        expect(classifyOutput('all fine')).toBeUndefined();
    });
});

describe('agent sessions', () => {
    let db: Database;
    beforeEach(() => {
        db = openDb(join(dir, 'a.db'));
        const now = nowIso();
        db.run("INSERT INTO projects (name, path, created_at, updated_at) VALUES ('p', ?, ?, ?)", [dir, now, now]);
    });
    afterEach(() => db.close(true));

    test('events on disk, cost recorded, run summary kept', async () => {
        const runs = newRunRepository({ DB: db });
        const run = runs.create({ project: 'p', task: 'T-1', state: 'building', artifactDir: join(dir, 'run') });
        const seen: string[] = [];
        const result = await runAgentSession(db, {
            run,
            role: 'builder',
            runner: fakeClaude(STREAM),
            model: 'haiku',
            prompt: 'go',
            cwd: dir,
            artifactDir: join(dir, 'run'),
            timeoutMs: 20_000,
            host: { login: false },
            onEvent: (e) => seen.push(e.kind),
        });
        expect(result.ok).toBe(true);
        const events = readEvents(join(dir, 'run'));
        expect(events.filter((e) => e.kind !== 'log').map((e) => e.kind)).toEqual([
            'start',
            'start',
            'tool',
            'say',
            'done',
            'exit',
        ]);
        expect(events.find((e) => e.kind === 'tool')).toMatchObject({
            actor: 'builder',
            text: 'Edit a.ts',
            detail: { tool: 'Edit' },
        });
        expect(events.find((e) => e.kind === 'done')?.text).toContain('$0.50');
        expect(seen).toHaveLength(7);

        const after = runs.get(run.id);
        expect(after?.costUsd).toBe(0.5);
        expect(after?.data).toMatchObject({
            builder_runner: 'fake-claude',
            builder_model: 'haiku',
            builder_session: 'sess-1',
            events_count: 7,
        });
        const cost = db.query('SELECT agent, runner, model, input_tokens, output_tokens, cost_usd FROM costs').get();
        expect(cost).toEqual({
            agent: 'builder',
            runner: 'fake-claude',
            model: 'haiku',
            input_tokens: 7,
            output_tokens: 9,
            cost_usd: 0.5,
        });

        // A second session on the same run keeps counting and adds cost.
        await runAgentSession(db, {
            run,
            role: 'verifier',
            runner: fakeClaude(STREAM),
            prompt: 'check',
            cwd: dir,
            artifactDir: join(dir, 'run'),
            timeoutMs: 20_000,
            host: { login: false },
        });
        expect(runs.get(run.id)?.costUsd).toBe(1);
        expect(runs.get(run.id)?.data.events_count).toBe(14);
    });
});
