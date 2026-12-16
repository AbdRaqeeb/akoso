/**
 * Where Akoso keeps its files.
 *
 * Linux and macOS follow the XDG layout:
 *   config  ~/.config/akoso         (XDG_CONFIG_HOME)
 *   data    ~/.local/share/akoso    (XDG_DATA_HOME)  database, worktrees
 *   state   ~/.local/state/akoso    (XDG_STATE_HOME) logs, pid files
 *
 * Windows defaults to %LOCALAPPDATA%\akoso, unless the XDG variables above
 * are explicitly set (custom layouts and tests).
 */

import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const APP = 'akoso';

function base(xdgVar: string, fallback: string[]): string {
    const xdg = process.env[xdgVar];
    if (xdg) return join(xdg, APP);
    if (process.platform === 'win32') {
        const local = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
        return join(local, APP);
    }
    return join(homedir(), ...fallback, APP);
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

/** Shared skill library: `<config>/skills/<name>/SKILL.md`. */
export const skillsDir = (): string => join(configDir(), 'skills');

/** Template library: `<config>/templates/<name>.json`. */
export const templatesDir = (): string => join(configDir(), 'templates');

/** The SQLite database. `AKOSO_DB` overrides it (tests, a second instance). */
export function dbPath(): string {
    const override = process.env.AKOSO_DB;
    return override ? expand(override) : join(dataDir(), `${APP}.db`);
}

/** The real path (symlinks resolved) if the path exists, else the expanded path. */
export function realPath(path: string): string {
    try {
        // The native call also expands Windows 8.3 short names (RUNNER~1 -> runneradmin).
        return realpathSync.native(expand(path));
    } catch {
        try {
            return realpathSync(expand(path));
        } catch {
            return expand(path);
        }
    }
}

/**
 * True if two paths name the same place. Compares real paths, because tools
 * report them (on macOS /var is a symlink to /private/var), and ignores case
 * on Windows.
 */
export function samePath(a: string, b: string): boolean {
    const x = realPath(a);
    const y = realPath(b);
    return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
}
