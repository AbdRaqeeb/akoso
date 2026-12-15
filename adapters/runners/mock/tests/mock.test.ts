import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunnerEvent, RunRequest } from '@alakoso/adapter-sdk';
import mock from '../src';

let dir: string;
beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'alakoso-mock-'));
    await Bun.spawn(['git', 'init', '-q', dir]).exited;
    await Bun.spawn(['git', '-C', dir, 'config', 'user.email', 'mock@example.com']).exited;
    await Bun.spawn(['git', '-C', dir, 'config', 'user.name', 'mock']).exited;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const req = (role: string): RunRequest => ({
    role,
    prompt: 'do the thing',
    cwd: dir,
    artifactDir: join(dir, '.run'),
    extraDirs: [],
    timeoutMs: 10_000,
    env: {},
    project: 'p',
    task: 'M1.1',
    runId: 1,
});

test('builder writes and commits; events stream; result is ok', async () => {
    if (mock.mode !== 'custom') throw new Error('expected custom runner');
    const handle = mock.start(req('builder'));
    const events: RunnerEvent[] = [];
    for await (const e of handle.events) events.push(e);
    const result = await handle.result;
    expect(result.ok).toBe(true);
    expect(events.some((e) => e.type === 'tool_call' && e.summary.startsWith('Commit'))).toBe(true);
    const log = await new Response(Bun.spawn(['git', '-C', dir, 'log', '--oneline']).stdout).text();
    expect(log).toContain('feat(mock): M1.1');
});

test('verifier writes a PASS verdict', async () => {
    if (mock.mode !== 'custom') throw new Error('expected custom runner');
    const result = await mock.start(req('verifier')).result;
    expect(result.finalText).toBe('verdict PASS');
    expect(readFileSync(join(dir, '.run', 'verify.md'), 'utf8')).toContain('Verdict: PASS');
});
