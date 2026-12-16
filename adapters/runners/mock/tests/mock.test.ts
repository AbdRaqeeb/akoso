import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunnerEvent, RunRequest } from '@akoso/adapter-sdk';
import mock from '../src';

let dir: string;
beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'akoso-mock-'));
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

test('AKOSO_MOCK_ASK asks on the first builder turn, then resumes with the same session id', async () => {
    process.env.AKOSO_MOCK_ASK = '1';
    try {
        if (mock.mode !== 'custom') throw new Error('expected custom runner');
        const first = mock.start(req('builder'));
        const events: RunnerEvent[] = [];
        for await (const e of first.events) {
            events.push(e);
            if (e.type === 'ask') first.stop();
        }
        const asked = await first.result;
        expect(events.some((e) => e.type === 'ask' && e.question.includes('M1.1'))).toBe(true);
        expect(asked.sessionId).toMatch(/^mock-/);
        const resumed = mock.start({ ...req('builder'), resumeSession: asked.sessionId });
        const result = await resumed.result;
        expect(result.ok).toBe(true);
        expect(result.sessionId).toBe(asked.sessionId);
    } finally {
        delete process.env.AKOSO_MOCK_ASK;
    }
});

test('verifier writes a PASS verdict', async () => {
    if (mock.mode !== 'custom') throw new Error('expected custom runner');
    const result = await mock.start(req('verifier')).result;
    expect(result.finalText).toBe('verdict PASS');
    expect(readFileSync(join(dir, '.run', 'verify.md'), 'utf8')).toContain('Verdict: PASS');
});

test('lead replies with a deterministic JSON plan; AKOSO_MOCK_PLAN forces plan mode', async () => {
    if (mock.mode !== 'custom') throw new Error('expected custom runner');
    const result = await mock.start(req('lead')).result;
    expect(result.ok).toBe(true);
    const plan = JSON.parse(result.finalText) as {
        summary: string;
        tasks: { title: string; acceptance: string[]; assignee: string; blockedBy: string[] }[];
    };
    expect(plan.summary).toContain('Mock plan');
    expect(plan.tasks).toHaveLength(3);
    expect(plan.tasks[0]).toMatchObject({ title: 'Survey the existing code', assignee: 'researcher', blockedBy: [] });
    expect(plan.tasks[1]?.blockedBy).toEqual(['Survey the existing code']);
    expect(plan.tasks[2]?.acceptance.length).toBeGreaterThan(0);
    // Planning is read-only: the mock wrote nothing to the worktree.
    const status = await new Response(Bun.spawn(['git', '-C', dir, 'status', '--porcelain']).stdout).text();
    expect(status.trim()).toBe('');

    process.env.AKOSO_MOCK_PLAN = '1';
    try {
        const forced = await mock.start(req('researcher')).result;
        expect(JSON.parse(forced.finalText).tasks).toHaveLength(3);
        expect(() => readFileSync(join(dir, 'docs', 'research', 'mock-research.md'), 'utf8')).toThrow();
    } catch (error) {
        if (!(error instanceof Error) || !/ENOENT/.test(error.message)) throw error;
    } finally {
        delete process.env.AKOSO_MOCK_PLAN;
    }
});

test('declares where its CLI reads skills', () => {
    expect(mock.skillsDir).toBe('.claude/skills');
});
