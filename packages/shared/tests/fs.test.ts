import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendOnce, humanDuration, newestMtime, parseIso, readJson, slug, tail, writeJsonAtomic } from '../src';

let dir: string;
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'alakoso-fs-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('writeJsonAtomic creates folders and leaves no temp files', () => {
    const path = join(dir, 'a', 'b', 'state.json');
    writeJsonAtomic(path, { ok: true });
    writeJsonAtomic(path, { ok: 2 });
    expect(readJson(path, {})).toEqual({ ok: 2 });
    expect(readdirSync(join(dir, 'a', 'b'))).toEqual(['state.json']);
});

test('readJson falls back on missing or broken files', () => {
    writeFileSync(join(dir, 'bad.json'), '{nope');
    expect(readJson(join(dir, 'bad.json'), 7)).toBe(7);
    expect(readJson(join(dir, 'missing.json'), 'x')).toBe('x');
});

test('tail returns the last lines', () => {
    const path = join(dir, 'log');
    writeFileSync(path, 'a\nb\nc\nd\n');
    expect(tail(path, 2)).toBe('c\nd\n');
    expect(tail(join(dir, 'missing'))).toBe('');
});

test('appendOnce appends a block only once', () => {
    const path = join(dir, '.gitignore');
    writeFileSync(path, 'node_modules');
    expect(appendOnce(path, '# alakoso\n.alakoso/runs/\n')).toBe(true);
    expect(appendOnce(path, '# alakoso\n.alakoso/runs/\n')).toBe(false);
    expect(readFileSync(path, 'utf8')).toBe('node_modules\n# alakoso\n.alakoso/runs/\n');
});

test('newestMtime ignores missing files', () => {
    const path = join(dir, 'x');
    writeFileSync(path, '1');
    expect(newestMtime([path, join(dir, 'nope')])).toBeGreaterThan(0);
    expect(newestMtime([join(dir, 'nope')])).toBe(0);
});

test('slug, humanDuration, parseIso', () => {
    expect(slug('M1.9 build the thing!')).toBe('M1.9-build-the-thing');
    expect(slug('///')).toBe('x');
    expect(humanDuration(42)).toBe('42s');
    expect(humanDuration(185)).toBe('3m 05s');
    expect(humanDuration(7620)).toBe('2h 07m');
    expect(humanDuration(undefined)).toBe('-');
    expect(parseIso('2026-12-15T10:00:00+00:00')).toBe(Date.UTC(2026, 11, 15, 10) / 1000);
    expect(parseIso('garbage')).toBeNull();
});
