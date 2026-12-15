/** File helpers that behave the same on every platform. */

import {
    appendFileSync,
    existsSync,
    mkdirSync,
    readFileSync,
    renameSync,
    statSync,
    unlinkSync,
    writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * Write a file atomically: write a temp file next to it, then rename. On
 * Windows the rename fails while another process (the dashboard, a loop) has
 * the target open, so it is retried briefly.
 */
export function writeFileAtomic(path: string, data: string): void {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = join(dirname(path), `.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    writeFileSync(tmp, data);
    try {
        for (let attempt = 0; ; attempt++) {
            try {
                renameSync(tmp, path);
                return;
            } catch (error) {
                const code = (error as NodeJS.ErrnoException).code;
                if (
                    process.platform !== 'win32' ||
                    (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') ||
                    attempt >= 19
                ) {
                    throw error;
                }
                Bun.sleepSync(50);
            }
        }
    } finally {
        if (existsSync(tmp)) unlinkSync(tmp);
    }
}

export function writeJsonAtomic(path: string, value: unknown): void {
    writeFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** Read and parse JSON, or `fallback` if the file is missing or invalid. */
export function readJson<T>(path: string, fallback: T): T {
    try {
        return JSON.parse(readFileSync(path, 'utf8')) as T;
    } catch {
        return fallback;
    }
}

/** Last `lines` lines of a text file; '' if it cannot be read. */
export function tail(path: string, lines = 80): string {
    try {
        const text = readFileSync(path, 'utf8');
        const parts = text.split('\n');
        if (parts.at(-1) === '') parts.pop();
        return parts.slice(-lines).join('\n') + (text.endsWith('\n') && parts.length ? '\n' : '');
    } catch {
        return '';
    }
}

/** Append `block` unless its first line is already in the file. Returns true if it appended. */
export function appendOnce(path: string, block: string): boolean {
    const marker = block.trim().split('\n')[0] ?? '';
    const current = existsSync(path) ? readFileSync(path, 'utf8') : '';
    if (marker && current.includes(marker)) return false;
    mkdirSync(dirname(path), { recursive: true });
    const lead = current && !current.endsWith('\n') ? '\n' : current ? '\n' : '';
    appendFileSync(path, `${lead}${block.trimEnd()}\n`);
    return true;
}

/** Newest modification time (ms) among `paths`; 0 if none exist. Used for stall detection. */
export function newestMtime(paths: string[]): number {
    let newest = 0;
    for (const p of paths) {
        try {
            newest = Math.max(newest, statSync(p).mtimeMs);
        } catch {
            // missing
        }
    }
    return newest;
}
