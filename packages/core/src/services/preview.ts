/** Preview service: start, stop, restart, status and log tail for a project's dev server. */

import { spawn } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { basename, join, resolve } from 'node:path';
import type { ResolvedProject } from '@akoso/config';
import {
    appError,
    dataDir,
    findBash,
    isWindows,
    killTree,
    logger,
    nowIso,
    pidAlive,
    setProcessTitle,
    shellQuote,
} from '@akoso/shared';
import type {
    Preview,
    PreviewContext,
    PreviewPayload,
    PreviewService,
    PreviewStatus,
    PreviewStatusValue,
    PreviewTail,
} from '../types/preview';

const ANSI_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, 'g');
const CODE_RE = /(verify-email|magic[- ]?link|one[- ]?time|\botp\b|passcode|verification code|token=)/i;
const START_WAIT_MS = 20_000;
const STOP_WAIT_MS = 5_000;

/** JavaScript launcher used when the server runs under bun/node: names itself and runs the shell detached. */
const PREVIEW_LAUNCHER_SOURCE = String.raw`
const payload = JSON.parse(process.env.AKOSO_PREVIEW_PAYLOAD || '{}');
delete process.env.AKOSO_PREVIEW_PAYLOAD;
if (payload.title) process.title = payload.title;
const { spawn } = require('node:child_process');
const fs = require('node:fs');
function append(text) {
    try {
        fs.appendFileSync(payload.logPath, '\n' + text + '\n');
    } catch {}
}
let fd;
try {
    fd = fs.openSync(payload.logPath, 'a');
} catch (error) {
    append('preview failed to open log: ' + String(error));
    process.exit(1);
}
let child;
try {
    child = spawn(payload.command[0], payload.command.slice(1), {
        cwd: payload.cwd,
        env: process.env,
        stdio: ['ignore', fd, fd],
        windowsHide: true,
    });
} catch (error) {
    append('preview failed to start: ' + String(error));
    try { fs.closeSync(fd); } catch {}
    process.exit(1);
}
child.on('error', function (error) {
    append('preview failed to start: ' + String(error));
    try { fs.closeSync(fd); } catch {}
    process.exit(1);
});
child.on('exit', function (code, signal) {
    try { fs.closeSync(fd); } catch {}
    process.exit(code === null ? (signal ? 1 : 0) : code);
});
`;

function parsePayload(): PreviewPayload | undefined {
    const raw = process.env.AKOSO_PREVIEW_PAYLOAD;
    if (!raw) return undefined;
    try {
        return JSON.parse(raw) as PreviewPayload;
    } catch {
        return undefined;
    }
}

/**
 * Entry point for the detached launcher running inside the compiled Akoso
 * binary (`akoso _preview-launch`). Looks the same from the outside as the
 * `bun -e` launcher used in development/tests.
 */
export function previewLauncherMain(): Promise<number> {
    const payload = parsePayload();
    if (!payload) return Promise.resolve(1);
    delete process.env.AKOSO_PREVIEW_PAYLOAD;
    setProcessTitle(`preview-${payload.project}`);
    const append = (text: string) => {
        try {
            appendFileSync(payload.logPath, `\n${text}\n`);
        } catch {
            // the log may not be writable; the launcher still exits honestly
        }
    };
    return new Promise((resolveExit) => {
        let fd: number;
        try {
            fd = openSync(payload.logPath, 'a');
        } catch (error) {
            append(`preview failed to open log: ${String(error)}`);
            resolveExit(1);
            return;
        }
        let child: ReturnType<typeof spawn>;
        try {
            child = spawn(payload.command[0] as string, payload.command.slice(1), {
                cwd: payload.cwd,
                env: process.env,
                stdio: ['ignore', fd, fd],
                windowsHide: true,
            });
        } catch (error) {
            append(`preview failed to start: ${String(error)}`);
            try {
                closeSync(fd);
            } catch {
                // already closed
            }
            resolveExit(1);
            return;
        }
        let settled = false;
        const done = (code: number) => {
            if (settled) return;
            settled = true;
            try {
                closeSync(fd);
            } catch {
                // already closed
            }
            resolveExit(code);
        };
        child.on('error', (error) => {
            append(`preview failed to start: ${String(error)}`);
            done(1);
        });
        child.on('exit', (code, signal) => done(code ?? (signal ? 1 : 0)));
    });
}

interface PreviewConfig {
    command: string;
    url: string;
    port: number;
    cwd: string;
    configured: boolean;
}

function readPreviewConfig(project: ResolvedProject): PreviewConfig {
    const pv = project.preview;
    const command = String(pv?.command ?? '').trim();
    let url = String(pv?.url ?? '').trim();
    let port = Number(pv?.port ?? 0);
    if (!Number.isInteger(port) || port < 0) port = 0;
    if (!port && url) {
        try {
            const parsed = new URL(url);
            if (parsed.port) {
                port = Number(parsed.port);
            } else if (parsed.protocol === 'http:') {
                port = 80;
            } else if (parsed.protocol === 'https:') {
                port = 443;
            }
        } catch {
            // leave port 0; start will explain what is missing
        }
    }
    if (!url && port) url = `http://localhost:${port}`;
    const cwd = resolve(project.repo, String(pv?.cwd || '.'));
    return { command, url, port, cwd, configured: Boolean(command && url && port > 0) };
}

function portOpen(port: number): Promise<boolean> {
    if (!port) return Promise.resolve(false);
    return new Promise((resolveOpen) => {
        let settled = false;
        const socket: Socket = createConnection({ host: '127.0.0.1', port });
        const finish = (open: boolean) => {
            if (settled) return;
            settled = true;
            socket.removeAllListeners();
            socket.destroy();
            resolveOpen(open);
        };
        socket.setTimeout(250, () => finish(false));
        socket.once('connect', () => finish(true));
        socket.once('error', () => finish(false));
    });
}

function quoteEnvScript(path: string): string {
    return isWindows ? path.replace(/\\/g, '/') : path;
}

function buildPreviewPayload(project: ResolvedProject, config: PreviewConfig, logPath: string): PreviewPayload {
    let prefix = '';
    if (project.preview?.env_script !== false && project.isolation?.env_script) {
        const envPath = resolve(project.repo, project.isolation.env_script);
        if (existsSync(envPath)) {
            prefix = `set -a; source ${shellQuote(quoteEnvScript(envPath))}; set +a; `;
        }
    }
    return {
        project: project.project,
        title: `akoso-preview-${project.project}`,
        command: [findBash(), '-lc', `${prefix}${config.command}`],
        cwd: config.cwd,
        logPath,
    };
}

function launchDetached(payload: PreviewPayload): number {
    const exec = process.execPath;
    const base = basename(exec)
        .toLowerCase()
        .replace(/\.exe$/, '');
    const args =
        base === 'bun' || base === 'node' || base === 'bun-debug'
            ? ['-e', PREVIEW_LAUNCHER_SOURCE]
            : ['_preview-launch'];
    const env = { ...process.env, AKOSO_PREVIEW_PAYLOAD: JSON.stringify(payload) };
    const child = spawn(exec, args, {
        cwd: payload.cwd,
        env,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
    });
    child.on('error', (error) => {
        logger.error({ project: payload.project, err: error }, 'preview launcher failed');
    });
    child.unref();
    if (!child.pid) throw new Error('preview launcher did not return a pid');
    return child.pid;
}

/** Run a project's preview server and expose its state and log. */
export function newPreviewService(input: PreviewContext): PreviewService {
    const { project, previews } = input;
    const root = input.previewsRoot ?? join(dataDir(), 'previews');
    const logPath = join(root, project.project, 'preview.log');
    const config = readPreviewConfig(project);

    async function status(): Promise<PreviewStatus> {
        const recorded = previews.get(project.project);
        const alive = pidAlive(recorded?.pid);
        const open = await portOpen(config.port);
        const external = open && !alive;
        const running = alive || open;
        let state: PreviewStatusValue = 'stopped';
        let error = recorded?.error ?? null;
        if (running) {
            state = 'running';
        } else if (recorded?.status === 'error') {
            state = 'error';
        } else if (recorded?.status === 'running' && recorded.pid) {
            state = 'error';
            error = recorded.error ?? 'preview server exited; see the log';
        }
        return {
            project: project.project,
            configured: config.configured,
            command: config.command,
            url: config.url,
            port: config.port,
            pid: recorded?.pid ?? null,
            pidAlive: alive,
            portOpen: open,
            running,
            external,
            status: state,
            error,
            startedAt: recorded?.startedAt ?? null,
            updatedAt: recorded?.updatedAt ?? null,
            logPath: recorded?.logPath || logPath,
        };
    }

    async function start(): Promise<PreviewStatus> {
        if (!config.command) {
            throw appError(
                'preview/invalid',
                `${project.project}: no preview command configured. Add \`preview.command\` and \`preview.port\` to .akoso/config.json.`
            );
        }
        if (!config.port) {
            throw appError(
                'preview/invalid',
                `${project.project}: no preview port configured. Add \`preview.port\` to .akoso/config.json.`
            );
        }
        if (!existsSync(config.cwd)) {
            throw appError('preview/invalid', `preview working directory does not exist: ${config.cwd}`);
        }
        const current = await status();
        if (current.pidAlive) return current;
        if (current.portOpen) {
            return { ...current, note: `port ${config.port} is already in use; linking to the existing server` };
        }

        mkdirSync(join(root, project.project), { recursive: true });
        writeFileSync(logPath, `\n=== ${nowIso()} ${config.command} (${config.cwd}) ===\n`);
        const payload = buildPreviewPayload(project, config, logPath);
        let pid: number;
        try {
            pid = launchDetached(payload);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            const now = nowIso();
            previews.save({
                project: project.project,
                pid: null,
                port: config.port,
                command: config.command,
                url: config.url,
                cwd: config.cwd,
                status: 'error',
                error: message,
                logPath,
                startedAt: now,
                updatedAt: now,
            });
            throw appError('preview/invalid', `could not start preview: ${message}`);
        }
        const startedAt = nowIso();
        const base = {
            project: project.project,
            pid,
            port: config.port,
            command: config.command,
            url: config.url,
            cwd: config.cwd,
            logPath,
            startedAt,
        };
        previews.save({ ...base, status: 'running', error: null, updatedAt: startedAt });

        const deadline = Date.now() + START_WAIT_MS;
        while (Date.now() < deadline) {
            if (await portOpen(config.port)) break;
            if (!pidAlive(pid)) break;
            await Bun.sleep(200);
        }
        const after = await status();
        if (after.running) {
            previews.save({ ...base, status: 'running', error: null, updatedAt: nowIso() });
            return status();
        }
        const error = `preview server did not start on port ${config.port}; see ${logPath}`;
        previews.save({ ...base, status: 'error', error, updatedAt: nowIso() });
        return status();
    }

    async function stop(): Promise<PreviewStatus> {
        const recorded = previews.get(project.project);
        const pid = recorded?.pid ?? null;
        const wasAlive = pidAlive(pid);
        if (pid && wasAlive) {
            killTree(pid, false);
            for (let i = 0; i < 10 && pidAlive(pid); i++) await Bun.sleep(100);
            if (pidAlive(pid)) killTree(pid, true);
            const deadline = Date.now() + STOP_WAIT_MS;
            while (Date.now() < deadline) {
                if (!(await portOpen(config.port))) break;
                await Bun.sleep(250);
            }
        }
        if (recorded) {
            previews.save({
                ...recorded,
                pid: null,
                port: recorded.port || config.port,
                command: recorded.command || config.command,
                url: recorded.url || config.url,
                status: 'stopped',
                error: null,
                startedAt: null,
                updatedAt: nowIso(),
            });
        }
        return status();
    }

    async function restart(): Promise<PreviewStatus> {
        await stop();
        await Bun.sleep(300);
        return start();
    }

    async function tail(lines = 300): Promise<PreviewTail> {
        const state = await status();
        let text = '';
        try {
            text = readFileSync(state.logPath, 'utf8');
        } catch {
            text = '';
        }
        text = text.replace(ANSI_RE, '');
        const rows = text.split(/\r?\n/);
        if (rows.at(-1) === '') rows.pop();
        const wanted = Math.max(1, Math.trunc(lines));
        const limited = rows.slice(-wanted).map((line) => line.slice(0, 1000));
        const highlights = limited.filter((line) => CODE_RE.test(line)).slice(-60);
        return {
            project: project.project,
            path: state.logPath,
            running: state.running,
            log: limited.join('\n'),
            highlights,
        };
    }

    return { status, start, stop, restart, tail };
}

export type { Preview };
