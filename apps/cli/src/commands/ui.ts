import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadSettings } from '@akoso/config';
import { acquireServiceLock } from '@akoso/core';
import {
    clearToken,
    ensureSetupCode,
    isLoopback,
    loadToken,
    newToken,
    setupCodePath,
    startServer,
    tokenFile,
} from '@akoso/server';
import { setProcessTitle } from '@akoso/shared';
import pkg from '../../../../package.json';
import { cliAccess } from '../auth';
import { builtins, loadConfiguredPlugins, usageError, withDatabase } from '../context';
import { output } from '../output';

export interface UiSetupNotice {
    needsSetup: boolean;
    setupUrl: string;
    setupCode: string | null;
}

/** First-run info for `akoso ui`: create and expose the setup code only while no users exist. */
export function prepareUiSetup(input: { hasUsers: boolean; baseUrl: string; setupCodeFile?: string }): UiSetupNotice {
    const base = (input.baseUrl || 'http://127.0.0.1:4500').replace(/\/+$/, '');
    if (input.hasUsers) return { needsSetup: false, setupUrl: `${base}/setup`, setupCode: null };
    const code = ensureSetupCode(input.setupCodeFile ?? setupCodePath());
    return { needsSetup: true, setupUrl: `${base}/setup`, setupCode: code };
}

export function setupNoticeLines(notice: UiSetupNotice): string[] {
    if (!notice.needsSetup) return [];
    const lines = [`No admin exists yet. Finish setup at ${notice.setupUrl}`];
    if (notice.setupCode) {
        lines.push(`From another device, enter this one-time setup code: ${notice.setupCode}`);
    }
    return lines;
}

/**
 * Where the built dashboard is: AKOSO_WEB, then `web/` next to the
 * compiled binary, then the repo's apps/web/dist when run from source.
 */
export function findWebDir(): string | undefined {
    const candidates = [
        process.env.AKOSO_WEB,
        join(dirname(process.execPath), 'web'),
        join(import.meta.dir, 'web'),
        resolve(import.meta.dir, '../../../web/dist'),
    ];
    return candidates.find((dir) => dir && existsSync(join(dir, 'index.html')));
}

/** akoso ui [--host H] [--port P] [--open]: serve the dashboard and API. */
export async function ui(argv: string[]): Promise<number> {
    const { values } = parseArgs({
        args: argv,
        options: { host: { type: 'string' }, port: { type: 'string' }, open: { type: 'boolean' } },
    });
    const settings = loadSettings();
    const host = values.host ?? settings.ui.host;
    const port = Number(values.port ?? settings.ui.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw usageError(`not a port: ${values.port}`);
    const hasUsers = withDatabase((db) => cliAccess(db).users().length > 0);
    const setup = prepareUiSetup({ hasUsers, baseUrl: settings.server.base_url });
    if (setup.needsSetup && !isLoopback(host) && !loadToken()) {
        newToken();
        output.log(`Other devices can reach this address, so it needs a sign-in token.`);
        output.log(`Created one in ${tokenFile()}. Show it with \`akoso token\`.`);
    }
    const webDir = findWebDir();
    if (!webDir) output.log('The dashboard is not built (run `bun run build:web`); serving the API only.');
    setProcessTitle('ui');
    let server: ReturnType<typeof startServer>;
    try {
        const registry = builtins();
        const failures = await loadConfiguredPlugins(registry, settings.plugins ?? [], process.cwd());
        for (const failure of failures) {
            output.error(`Plugin ${failure.spec.use} failed to load: ${failure.error}`);
        }
        server = startServer({
            host,
            port,
            version: pkg.version,
            webDir,
            registry,
            bus: registry.bus,
        });
    } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === 'EADDRINUSE') {
            output.error(`Port ${port} is in use. Pick another with --port, or stop what is using it.`);
            return 1;
        }
        throw error;
    }
    const lock = acquireServiceLock('ui');
    try {
        const shown = host === '0.0.0.0' || host === '::' ? 'localhost' : host;
        output.log(
            `Akoso ${pkg.version} dashboard: http://${shown.includes(':') ? `[${shown}]` : shown}:${server.port}`
        );
        for (const line of setupNoticeLines(setup)) output.log(line);
        if (values.open) {
            const opener =
                process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
            Bun.spawn([opener, `http://${shown}:${server.port}`], { stdio: ['ignore', 'ignore', 'ignore'] });
        }
        await new Promise<void>((done) => {
            const stop = () => {
                server.stop();
                done();
            };
            process.once('SIGINT', stop);
            process.once('SIGTERM', stop);
        });
    } finally {
        lock.release();
    }
    return 0;
}

/** akoso token [--new | --clear]: show, rotate or remove the dashboard sign-in token. */
export function token(argv: string[]): number {
    const { values } = parseArgs({ args: argv, options: { new: { type: 'boolean' }, clear: { type: 'boolean' } } });
    if (values.clear) {
        output.log(
            clearToken()
                ? 'Removed the token. The dashboard is open to anyone who can reach it (loopback only).'
                : 'There was no token.'
        );
        return 0;
    }
    if (process.env.AKOSO_TOKEN && !values.new) {
        output.log(process.env.AKOSO_TOKEN);
        return 0;
    }
    const current = values.new ? newToken() : loadToken();
    if (!current) {
        output.log('No token yet. Create one with `akoso token --new`.');
        return 1;
    }
    output.log(current);
    if (values.new) output.log('Every device that was signed in must sign in again.');
    return 0;
}
