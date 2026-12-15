import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import files from '../src';

let repo: string;
beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'alakoso-files-'));
    const dir = join(repo, '.alakoso', 'tasks');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'T-001.md'), '# Build the API\n\nDetails.\n- Accept: GET /health returns 200\n');
    writeFileSync(join(dir, 'T-002.done.md'), '# Old task\n');
    writeFileSync(join(dir, 'T-003.md'), '# Blocked one\nstatus: blocked\n');
    writeFileSync(join(dir, 'README.md'), '# not a task\n');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

test('loads files as tasks and ticks them', async () => {
    const ctx = { repo, options: {} };
    const tasks = await files.load(ctx);
    expect(tasks.map((t) => `${t.key}:${t.state}:${t.title}`)).toEqual([
        'T-001:open:Build the API',
        'T-002:done:Old task',
        'T-003:blocked:Blocked one',
    ]);
    expect(tasks[0]?.acceptance).toEqual(['GET /health returns 200']);
    expect(await files.markDone?.(ctx, { key: 'T-001' })).toBe(true);
    expect(readFileSync(join(repo, '.alakoso', 'tasks', 'T-001.md'), 'utf8')).toContain('status: done');
    expect(await files.markDone?.(ctx, { key: 'T-003' })).toBe(true);
    expect(readFileSync(join(repo, '.alakoso', 'tasks', 'T-003.md'), 'utf8')).toContain('status: done');
    expect((await files.load(ctx)).every((t) => t.state === 'done')).toBe(true);
    expect(await files.markDone?.(ctx, { key: 'T-002' })).toBe(false);
});
