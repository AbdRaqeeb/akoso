import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareUiSetup, setupNoticeLines } from '../src/commands/ui';

test('ui setup notice creates and prints a one-time code only when no users exist', () => {
    const dir = mkdtempSync(join(tmpdir(), 'akoso-ui-setup-'));
    try {
        const file = join(dir, 'setup-code');
        const first = prepareUiSetup({ hasUsers: false, baseUrl: 'http://127.0.0.1:4500/', setupCodeFile: file });
        const code = first.setupCode ?? '';
        expect(first.needsSetup).toBe(true);
        expect(first.setupUrl).toBe('http://127.0.0.1:4500/setup');
        expect(code.length).toBeGreaterThan(10);
        expect(existsSync(file)).toBe(true);
        expect(readFileSync(file, 'utf8').trim()).toBe(code);
        const lines = setupNoticeLines(first).join('\n');
        expect(lines).toContain('http://127.0.0.1:4500/setup');
        expect(lines).toContain(code);

        const again = prepareUiSetup({ hasUsers: false, baseUrl: 'http://127.0.0.1:4500', setupCodeFile: file });
        expect(again.setupCode).toBe(first.setupCode);

        const unused = join(dir, 'unused');
        const withAdmin = prepareUiSetup({ hasUsers: true, baseUrl: 'http://127.0.0.1:4500', setupCodeFile: unused });
        expect(withAdmin.needsSetup).toBe(false);
        expect(withAdmin.setupCode).toBeNull();
        expect(existsSync(unused)).toBe(false);
        expect(setupNoticeLines(withAdmin)).toEqual([]);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
