import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { builtins } from '../src/context';

const main = join(import.meta.dir, '..', 'src', 'main.ts');

function envFor(root: string, extra: Record<string, string> = {}) {
    return {
        ...(process.env as Record<string, string>),
        XDG_CONFIG_HOME: join(root, 'config'),
        XDG_DATA_HOME: join(root, 'data'),
        XDG_STATE_HOME: join(root, 'state'),
        LOCALAPPDATA: join(root, 'local'),
        AKOSO_DB: join(root, 'cli.db'),
        ...extra,
    };
}

test('builtins register all runner adapters', () => {
    const registry = builtins();
    expect([...registry.runners.keys()]).toEqual([
        'claude',
        'opencode',
        'codex',
        'gemini',
        'cursor',
        'process',
        'http',
        'mock',
    ]);
    for (const id of ['codex', 'gemini', 'cursor', 'process', 'http']) {
        const runner = registry.runner(id);
        expect(runner.kind).toBe('runner');
        expect(runner.displayName.length).toBeGreaterThan(0);
    }
});

test('akoso adapters and doctor list every runner', () => {
    const root = mkdtempSync(join(tmpdir(), 'akoso-adapters-cli-'));
    try {
        const adapters = Bun.spawnSync([process.execPath, main, 'adapters'], { env: envFor(root), cwd: root });
        const adaptersOut = adapters.stdout.toString();
        expect(adapters.exitCode).toBe(0);
        for (const id of ['codex', 'gemini', 'cursor', 'process', 'http']) {
            expect(adaptersOut).toContain(id);
        }

        // Empty PATH means no real agent CLI can be found or executed by checkEnv.
        const doctor = Bun.spawnSync([process.execPath, main, 'doctor'], {
            env: envFor(root, {
                PATH: '',
                AKOSO_PROCESS_COMMAND: '',
                AKOSO_HTTP_URL: '',
            }),
            cwd: root,
        });
        const doctorOut = doctor.stdout.toString();
        for (const id of ['codex', 'gemini', 'cursor', 'process', 'http']) {
            expect(doctorOut).toContain(`runner     ${id}:`);
        }
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
