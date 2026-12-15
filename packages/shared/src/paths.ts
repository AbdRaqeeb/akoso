/**
 * Where Alákòóso keeps its files.
 *
 * Linux and macOS follow the XDG layout:
 *   config  ~/.config/alakoso         (XDG_CONFIG_HOME)
 *   data    ~/.local/share/alakoso    (XDG_DATA_HOME)  database, worktrees
 *   state   ~/.local/state/alakoso    (XDG_STATE_HOME) logs, pid files
 *
 * Windows keeps all three under %LOCALAPPDATA%\alakoso.
 */

import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const APP = 'alakoso';

function base(xdgVar: string, fallback: string[]): string {
    if (process.platform === 'win32') {
        const local = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
        return join(local, APP);
    }
    const xdg = process.env[xdgVar];
    return join(xdg ? xdg : join(homedir(), ...fallback), APP);
}

/** Expand a leading `~` and make the path absolute. */
export function expand(path: string): string {
    if (path === '~') return homedir();
    if (path.startsWith('~/') || path.startsWith('~\\')) return join(homedir(), path.slice(2));
    return resolve(path);
}

export const configDir = (): string => base('XDG_CONFIG_HOME', ['.config']);
export const dataDir = (): string => base('XDG_DATA_HOME', ['.local', 'share']);
export const stateDir = (): string => base('XDG_STATE_HOME', ['.local', 'state']);

/** The SQLite database. `ALAKOSO_DB` overrides it (tests, a second instance). */
export function dbPath(): string {
    const override = process.env.ALAKOSO_DB;
    return override ? expand(override) : join(dataDir(), `${APP}.db`);
}
