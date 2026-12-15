import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    bashCommand,
    cwdProcesses,
    isWindows,
    killCwdProcesses,
    killTree,
    lineSplitter,
    pidAlive,
    run,
    runSync,
    shellJoin,
    shellQuote,
    stream,
} from '../src';

const posix = test.skipIf(isWindows);
let dir: string;
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'alakoso-proc-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function waitFor(check: () => boolean, ms = 5000): Promise<boolean> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        if (check()) return true;
        await Bun.sleep(50);
    }
    return check();
}

describe('quoting', () => {
    test('quotes only when needed and survives single quotes', () => {
        expect(shellQuote('abc/def.txt')).toBe('abc/def.txt');
        expect(shellQuote('')).toBe("''");
        expect(shellQuote("it's here")).toBe(`'it'\\''s here'`);
        expect(shellJoin(['echo', 'a b'])).toBe("echo 'a b'");
    });

    test('quoted arguments reach the program unchanged', async () => {
        const tricky = `a 'b' "c" $HOME \`x\` ; |`;
        const result = await run(bashCommand(['printf', '%s', tricky], { login: false }));
        expect(result.stdout).toBe(tricky);
    });
});

describe('run', () => {
    test('a missing program is exit 127, not a throw', async () => {
        const result = await run(['definitely-not-a-real-program-xyz']);
        expect(result.code).toBe(127);
        expect(runSync(['definitely-not-a-real-program-xyz']).code).toBe(127);
    });

    test('invalid UTF-8 is replaced, not fatal', async () => {
        const result = await run(bashCommand("printf 'ok \\xff\\xfe end'", { login: false }));
        expect(result.stdout).toBe('ok �� end');
    });

    test('env, cwd and stdin are passed through', async () => {
        const result = await run(bashCommand('echo "$FOO $(pwd -P)"; cat', { login: false }), {
            cwd: dir,
            env: { FOO: 'bar' },
            input: 'from stdin',
        });
        expect(result.stdout).toContain('bar ');
        expect(result.stdout).toContain('from stdin');
    });

    posix('a timeout kills the command and reports it', async () => {
        const started = Date.now();
        const result = await run(['sleep', '30'], { timeoutMs: 300 });
        expect(result.timedOut).toBe(true);
        expect(result.code).toBe(-9);
        expect(Date.now() - started).toBeLessThan(5000);
    });
});

describe('bash and env script', () => {
    test('the env script is exported before the command', async () => {
        writeFileSync(join(dir, 'env.sh'), 'GREETING=hello-from-env\n');
        const result = await run(bashCommand('echo "$GREETING"', { login: false, envScript: 'env.sh', cwd: dir }), {
            cwd: dir,
        });
        expect(result.stdout.trim()).toBe('hello-from-env');
    });

    test('a missing env script is skipped', async () => {
        const result = await run(bashCommand('echo fine', { login: false, envScript: 'nope.sh', cwd: dir }), {
            cwd: dir,
        });
        expect(result.stdout.trim()).toBe('fine');
    });

    posix('login shells work', async () => {
        const result = await run(bashCommand(['echo', 'login ok']), { timeoutMs: 20_000 });
        expect(result.stdout).toContain('login ok');
    });
});

describe('stream', () => {
    test('streams lines from stdout and stderr and reports the exit code', async () => {
        const lines: string[] = [];
        const handle = stream(bashCommand('echo one; echo two >&2; printf three; exit 3', { login: false }), {
            onLine: (l) => lines.push(l),
        });
        const result = await handle.exited;
        expect(result.code).toBe(3);
        expect(lines.sort()).toEqual(['one', 'three', 'two']);
    });

    test('keeps multi-byte characters split across chunks intact', () => {
        const out: string[] = [];
        const split = lineSplitter((l) => out.push(l));
        const bytes = new TextEncoder().encode('Alákòóso ✓\r\nnext');
        for (const b of bytes) split.push(new Uint8Array([b]));
        split.flush();
        expect(out).toEqual(['Alákòóso ✓', 'next']);
    });

    posix('stop() kills the whole tree, including grandchildren', async () => {
        const pidFile = join(dir, 'grandchild.pid');
        const handle = stream(bashCommand(`sleep 60 & echo $! > ${shellQuote(pidFile)}; wait`, { login: false }));
        expect(await waitFor(() => Bun.file(pidFile).size > 0)).toBe(true);
        const grandchild = Number((await Bun.file(pidFile).text()).trim());
        expect(pidAlive(grandchild)).toBe(true);
        handle.stop(200);
        const result = await handle.exited;
        expect(result.stopped).toBe(true);
        expect(await waitFor(() => !pidAlive(grandchild))).toBe(true);
    });

    posix('timeout stops a stream', async () => {
        const handle = stream(['sleep', '30'], { timeoutMs: 200 });
        const result = await handle.exited;
        expect(result.timedOut).toBe(true);
        expect(result.code).toBe(-9);
    });

    test('a missing program resolves with 127', async () => {
        const result = await stream(['definitely-not-a-real-program-xyz']).exited;
        expect(result.code).toBe(127);
    });
});

describe('pids', () => {
    test('pidAlive: this process yes, nonsense no', () => {
        expect(pidAlive(process.pid)).toBe(true);
        expect(pidAlive(0)).toBe(false);
        expect(pidAlive(null)).toBe(false);
        expect(pidAlive(2 ** 22 + 12345)).toBe(false);
    });

    posix('killTree never kills the caller', () => {
        killTree(process.pid, true);
        expect(pidAlive(process.pid)).toBe(true);
    });

    posix(
        'finds and kills processes working inside a folder',
        async () => {
            const handle = stream(['sleep', '60'], { cwd: dir });
            expect(await waitFor(() => cwdProcesses(dir).includes(handle.pid))).toBe(true);
            expect(killCwdProcesses(dir)).toBeGreaterThanOrEqual(1);
            await handle.exited;
            expect(pidAlive(handle.pid)).toBe(false);
        },
        30_000
    );
});
