/** One-time setup code for creating the first admin from a non-loopback address. */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { stateDir } from '@akoso/shared';

export const SETUP_CODE_FILE = 'setup-code';

export function setupCodePath(): string {
    return join(stateDir(), SETUP_CODE_FILE);
}

export function loadSetupCode(file: string = setupCodePath()): string {
    try {
        return readFileSync(file, 'utf8').trim();
    } catch {
        return '';
    }
}

export function ensureSetupCode(file: string = setupCodePath()): string {
    const existing = loadSetupCode(file);
    if (existing) return existing;
    const code = randomBytes(18).toString('base64url');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${code}\n`, { mode: 0o600 });
    try {
        chmodSync(file, 0o600);
    } catch {
        /* Windows: ACLs, not modes */
    }
    return code;
}

export function clearSetupCode(file: string = setupCodePath()): boolean {
    if (!existsSync(file)) return false;
    try {
        rmSync(file);
        return true;
    } catch {
        return false;
    }
}

/** Constant-time comparison of the given setup code against the saved one. */
export function verifySetupCode(given: string | undefined, file: string = setupCodePath()): boolean {
    const expected = loadSetupCode(file);
    const actual = (given ?? '').trim();
    if (!expected || !actual) return false;
    const x = Buffer.from(expected);
    const y = Buffer.from(actual);
    return x.length === y.length && timingSafeEqual(x, y);
}
