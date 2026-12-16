/**
 * Running other programs on Linux, macOS and Windows.
 *
 * - Project commands and agent CLIs run through bash (Git Bash on Windows) as a
 *   login shell, so nvm/fnm/asdf paths are present, with an optional env
 *   script sourced first.
 * - Background children get their own process group, so stopping them never
 *   hits the caller, and the whole tree can be stopped at once.
 * - A program that is not installed is a failed command (exit 127), never a crash.
 * - Output is decoded as UTF-8 with replacement: an odd byte never throws.
 */

import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { appError } from './errors';

export const isWindows = process.platform === 'win32';

/** The error thrown when Windows has no usable bash. */
export function missingBashError() {
    return appError(
        'shell/missing-bash',
        'Akoso needs Git Bash on Windows (it runs project commands and agent CLIs through it).\n' +
            'Install Git for Windows from https://git-scm.com/download/win, or set AKOSO_BASH to bash.exe.'
    );
}

let cachedBash: string | undefined;

/** The bash that runs project commands and agent CLIs. */
export function findBash(): string {
    if (cachedBash) return cachedBash;
    if (!isWindows) {
        cachedBash = process.env.AKOSO_BASH || 'bash';
        return cachedBash;
    }
    const candidates: string[] = [];
    if (process.env.AKOSO_BASH) candidates.push(process.env.AKOSO_BASH);
    const git = Bun.which('git');
    if (git) {
        // ...\Git\cmd\git.exe or ...\Git\mingw64\bin\git.exe -> ...\Git
        let root = dirname(dirname(git));
        if (basename(root).toLowerCase() === 'mingw64') root = dirname(root);
        candidates.push(join(root, 'bin', 'bash.exe'), join(root, 'usr', 'bin', 'bash.exe'));
    }
    for (const base of [process.env.ProgramFiles, process.env.ProgramW6432, process.env.LOCALAPPDATA]) {
        if (!base) continue;
        candidates.push(join(base, 'Git', 'bin', 'bash.exe'), join(base, 'Programs', 'Git', 'bin', 'bash.exe'));
    }
    // C:\Windows\System32\bash.exe starts WSL, which sees paths differently: never use it.
    const onPath = Bun.which('bash');
    if (onPath && !/system32|windowsapps/i.test(onPath)) candidates.push(onPath);
    const found = candidates.find((p) => p && existsSync(p));
    if (!found) throw missingBashError();
    cachedBash = found;
    return found;
}

/** Quote one argument for bash. */
export function shellQuote(arg: string): string {
    if (arg === '') return "''";
    if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(arg)) return arg;
    return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export const shellJoin = (args: string[]): string => args.map(shellQuote).join(' ');

/**
 * On Windows a bare `claude` or `gh` may be a .cmd shim that CreateProcess
 * cannot start by name; resolve it through PATH and PATHEXT.
 */
export function resolveCommand(cmd: string[]): string[] {
    const [head, ...rest] = cmd;
    if (!isWindows || !head || head.includes('/') || head.includes('\\') || /\.[a-z0-9]+$/i.test(head)) return cmd;
    const found = Bun.which(head);
    return found ? [found, ...rest] : cmd;
}

export interface BashOptions {
    /** Login shell (-l): loads the user's profile so version managers are on PATH. Default true. */
    login?: boolean;
    /** Script (relative to cwd) whose variables are exported before the command, e.g. .akoso/env.sh. */
    envScript?: string;
    cwd?: string;
}

/** Wrap a command so it runs in bash, optionally as a login shell with an env script sourced. */
export function bashCommand(cmd: string[] | string, opts: BashOptions = {}): string[] {
    const inner = typeof cmd === 'string' ? cmd : `exec ${shellJoin(cmd)}`;
    let prefix = '';
    if (opts.envScript && existsSync(resolve(opts.cwd ?? '.', opts.envScript))) {
        prefix = `set -a; source ${shellQuote(opts.envScript)}; set +a; `;
    }
    return [findBash(), opts.login === false ? '-c' : '-lc', `${prefix}${inner}`];
}

export interface RunOptions {
    cwd?: string;
    /** Added to the current environment. */
    env?: Record<string, string>;
    timeoutMs?: number;
    /** Written to stdin, then closed. */
    input?: string;
}

export interface RunResult {
    code: number;
    stdout: string;
    stderr: string;
    timedOut: boolean;
}

const decoder = new TextDecoder('utf-8', { fatal: false });
const decode = (bytes: Uint8Array | null | undefined): string => (bytes ? decoder.decode(bytes) : '');
const mergedEnv = (env?: Record<string, string>) => ({ ...process.env, ...env }) as Record<string, string>;

function notFound(cmd: string[], error: unknown): RunResult {
    return { code: 127, stdout: '', stderr: `${cmd[0]}: ${String(error)}`, timedOut: false };
}

/** Run a command to completion and capture its output. Never throws for a missing program. */
export async function run(cmd: string[], opts: RunOptions = {}): Promise<RunResult> {
    const argv = resolveCommand(cmd);
    let proc: ReturnType<typeof Bun.spawn>;
    try {
        proc = Bun.spawn(argv, {
            cwd: opts.cwd,
            env: mergedEnv(opts.env),
            stdin: opts.input === undefined ? 'ignore' : new TextEncoder().encode(opts.input),
            stdout: 'pipe',
            stderr: 'pipe',
            windowsHide: true,
        });
    } catch (error) {
        return notFound(argv, error);
    }
    let timedOut = false;
    const timer = opts.timeoutMs
        ? setTimeout(() => {
              timedOut = true;
              killTree(proc.pid, true);
          }, opts.timeoutMs)
        : undefined;
    const [stdout, stderr, code] = await Promise.all([
        new Response(proc.stdout as ReadableStream).arrayBuffer(),
        new Response(proc.stderr as ReadableStream).arrayBuffer(),
        proc.exited,
    ]);
    if (timer) clearTimeout(timer);
    return {
        code: timedOut ? -9 : code,
        stdout: decode(new Uint8Array(stdout)),
        stderr: decode(new Uint8Array(stderr)),
        timedOut,
    };
}

/** Synchronous `run` for quick commands (git queries). No timeout kill of the tree; prefer `run`. */
export function runSync(cmd: string[], opts: Omit<RunOptions, 'input'> = {}): RunResult {
    const argv = resolveCommand(cmd);
    try {
        const proc = Bun.spawnSync(argv, {
            cwd: opts.cwd,
            env: mergedEnv(opts.env),
            stdout: 'pipe',
            stderr: 'pipe',
            timeout: opts.timeoutMs,
            windowsHide: true,
        });
        return {
            code: proc.exitCode ?? -9,
            stdout: decode(proc.stdout),
            stderr: decode(proc.stderr),
            timedOut: proc.exitCode === null,
        };
    } catch (error) {
        return notFound(argv, error);
    }
}

export interface StreamOptions extends RunOptions {
    /** Called for every output line (stdout and stderr interleaved), without the newline. */
    onLine?: (line: string) => void;
}

export interface StreamHandle {
    pid: number;
    /** Resolves when the process exits. code is -9 after a timeout or stop. */
    exited: Promise<{ code: number; timedOut: boolean; stopped: boolean }>;
    /** Stop the process tree: SIGTERM, then SIGKILL after `graceMs`. */
    stop(graceMs?: number): void;
}

/**
 * Start a long-running process in its own process group and stream its
 * output line by line. Used for agent sessions, checks and preview servers.
 */
export function stream(cmd: string[], opts: StreamOptions = {}): StreamHandle {
    const argv = resolveCommand(cmd);
    let timedOut = false;
    let stopped = false;
    let child: ChildProcess;
    try {
        child = spawn(argv[0] as string, argv.slice(1), {
            cwd: opts.cwd,
            env: mergedEnv(opts.env),
            detached: true,
            windowsHide: true,
            stdio: [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
        });
    } catch {
        return { pid: -1, exited: Promise.resolve({ code: 127, timedOut, stopped }), stop() {} };
    }
    const running = () => child.exitCode === null && child.signalCode === null;
    let closed = false;
    const closePipes = () => {
        for (const pipe of [child.stdin, child.stdout, child.stderr]) {
            try {
                pipe?.destroy();
            } catch {
                // already closed
            }
        }
    };
    const terminate = (graceMs = 2000) => {
        if (!child.pid) return;
        if (isWindows) {
            // taskkill /F ends the whole tree at once; no graceful console signal to try first.
            killTree(child.pid, true);
            if (!closed) closePipes();
            return;
        }
        if (!running()) {
            if (!closed) closePipes();
            return;
        }
        killTree(child.pid, false);
        setTimeout(() => {
            if (child.pid && running()) killTree(child.pid, true);
            // A descendant that escaped the tree must not keep the readers open.
            if (!closed) closePipes();
        }, graceMs).unref?.();
    };
    const exited = new Promise<{ code: number; timedOut: boolean; stopped: boolean }>((resolveExit) => {
        if (opts.input !== undefined) child.stdin?.end(opts.input);
        // One splitter per stream, so a partial line on stdout never joins one from stderr.
        const out = lineSplitter((line) => opts.onLine?.(line));
        const err = lineSplitter((line) => opts.onLine?.(line));
        child.stdout?.on('data', (b: Buffer) => out.push(b));
        child.stderr?.on('data', (b: Buffer) => err.push(b));
        const flush = () => {
            out.flush();
            err.flush();
        };
        child.on('error', () => {
            closed = true;
            flush();
            resolveExit({ code: 127, timedOut, stopped });
        });
        child.on('close', (code) => {
            closed = true;
            flush();
            resolveExit({ code: timedOut || stopped ? -9 : (code ?? -9), timedOut, stopped });
        });
    });
    if (opts.timeoutMs) {
        const timer = setTimeout(() => {
            timedOut = true;
            terminate();
        }, opts.timeoutMs);
        exited.finally(() => clearTimeout(timer));
    }
    return {
        pid: child.pid ?? -1,
        exited,
        stop: (graceMs) => {
            stopped = true;
            terminate(graceMs);
        },
    };
}

/** Split a byte stream into UTF-8 lines; a multi-byte character split across chunks stays intact. */
export function lineSplitter(onLine: (line: string) => void): { push(chunk: Uint8Array): void; flush(): void } {
    const streamDecoder = new TextDecoder('utf-8', { fatal: false });
    let buffer = '';
    return {
        push(chunk) {
            buffer += streamDecoder.decode(chunk, { stream: true });
            let index = buffer.indexOf('\n');
            while (index >= 0) {
                onLine(buffer.slice(0, index).replace(/\r$/, ''));
                buffer = buffer.slice(index + 1);
                index = buffer.indexOf('\n');
            }
        },
        flush() {
            buffer += streamDecoder.decode();
            if (buffer) onLine(buffer.replace(/\r$/, ''));
            buffer = '';
        },
    };
}

/** True if the process exists and is not a zombie. */
export function pidAlive(pid: number | null | undefined): boolean {
    if (!pid || pid <= 0) return false;
    try {
        // Signal 0 only tests for existence, on Windows too (Node/Bun implement it that way).
        process.kill(pid, 0);
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
    // A zombie still accepts signal 0 but will never do work.
    if (process.platform === 'linux') {
        try {
            const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
            return stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) !== 'Z';
        } catch {
            return true;
        }
    }
    if (process.platform === 'darwin') {
        const out = runSync(['ps', '-o', 'stat=', '-p', String(pid)]).stdout.trim();
        return !out.startsWith('Z');
    }
    return true;
}

/** Every descendant of `pid` (children, grandchildren, …), from `ps`. POSIX only. */
export function descendants(pid: number): number[] {
    const out = runSync(['ps', '-A', '-o', 'pid=,ppid=']).stdout;
    const children = new Map<number, number[]>();
    for (const line of out.split('\n')) {
        const [p, pp] = line.trim().split(/\s+/).map(Number);
        if (!p || pp === undefined || Number.isNaN(pp)) continue;
        const list = children.get(pp) ?? [];
        list.push(p);
        children.set(pp, list);
    }
    const found: number[] = [];
    const queue = [pid];
    while (queue.length) {
        const next = queue.shift() as number;
        for (const child of children.get(next) ?? []) {
            if (!found.includes(child)) {
                found.push(child);
                queue.push(child);
            }
        }
    }
    return found;
}

/**
 * Stop a process and everything it started. `force` uses SIGKILL (taskkill /F
 * on Windows). Never signals this process or its own process group.
 */
export function killTree(pid: number, force = false): void {
    if (!pid || pid <= 0 || pid === process.pid) return;
    if (isWindows) {
        // Windows has no SIGTERM for console programs; force-kill the tree in one call.
        // A graceful taskkill without /F can wait indefinitely for a console process.
        runSync(['taskkill', '/T', '/F', '/PID', String(pid)], { timeoutMs: 15_000 });
        return;
    }
    const signal = force ? 'SIGKILL' : 'SIGTERM';
    // Children that left the group (setsid, daemons) are found through ppid.
    const tree = descendants(pid);
    try {
        // The group exists only if pid leads one (we start children detached, so it does).
        process.kill(-pid, signal);
    } catch {
        // not a group leader, or already gone
    }
    for (const p of [pid, ...tree]) {
        if (p === process.pid) continue;
        try {
            process.kill(p, signal);
        } catch {
            // already gone
        }
    }
}

/** Processes whose working directory is inside `prefix` (leaked dev servers in a worktree). POSIX only. */
export function cwdProcesses(prefix: string): number[] {
    if (isWindows) return []; // no cheap per-process cwd query; worktree removal still works
    // Compare real paths: on macOS /var is a symlink to /private/var, and the OS reports the real one.
    const roots = new Set([resolve(prefix)]);
    try {
        roots.add(realpathSync(prefix));
    } catch {
        // folder gone; the plain path is all we have
    }
    const inside = (cwd: string) => [...roots].some((root) => cwd === root || cwd.startsWith(root + sep));
    const found: number[] = [];
    if (existsSync('/proc/self/cwd')) {
        for (const entry of readdirSync('/proc')) {
            if (!/^\d+$/.test(entry)) continue;
            const pid = Number(entry);
            if (pid === process.pid) continue;
            try {
                if (inside(readlinkSync(`/proc/${pid}/cwd`))) found.push(pid);
            } catch {
                // gone or not ours
            }
        }
        return found;
    }
    // macOS: no /proc, ask lsof.
    const out = runSync(['lsof', '-a', '-d', 'cwd', '-Fpn', '-w'], { timeoutMs: 20_000 }).stdout;
    let pid = 0;
    for (const line of out.split('\n')) {
        if (line.startsWith('p')) pid = Number(line.slice(1)) || 0;
        else if (line.startsWith('n') && pid && pid !== process.pid && inside(line.slice(1))) found.push(pid);
    }
    return found;
}

/** Stop every process working inside `prefix`. Returns how many were signalled. */
export function killCwdProcesses(prefix: string, force = false): number {
    const pids = cwdProcesses(prefix);
    for (const pid of pids) killTree(pid, force);
    return pids.length;
}

/**
 * Name this process (akoso-ui, akoso-supervisor, akoso-build, …) so it
 * is recognisable in ps, top and Activity Monitor. Best effort: some
 * platforms show only the executable name.
 */
export function setProcessTitle(command: string): string {
    const names: Record<string, string> = {
        ui: 'akoso-ui',
        supervise: 'akoso-supervisor',
        _build: 'akoso-build',
        _verify: 'akoso-verify',
        _chat: 'akoso-chat',
    };
    const name = names[command] ?? `akoso-${command.replace(/^_+/, '')}`;
    try {
        process.title = name;
    } catch {
        // read-only on some platforms
    }
    return name;
}
