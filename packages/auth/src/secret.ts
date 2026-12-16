/** Better Auth's signing secret: config/env first, then a persisted generated file. */

import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { configDir } from '@akoso/shared';
import type { AuthConfig } from './types';

export const SECRET_FILE = 'auth-secret';

export function authSecretPath(): string {
    return join(configDir(), SECRET_FILE);
}

export interface ResolveSecretOptions {
    config?: AuthConfig;
    env?: Record<string, string | undefined>;
    /** Override for tests; defaults to `<config dir>/auth-secret`. */
    file?: string;
}

/**
 * Prefer an explicit config/env secret (`config.auth.secret`, AKOSO_AUTH_SECRET,
 * BETTER_AUTH_SECRET). Otherwise create a random secret once in the user's
 * config folder (mode 0600) and reuse it. Works in the compiled binary because
 * it only reads/writes the user's normal config directory.
 */
export function resolveAuthSecret(options: ResolveSecretOptions = {}): string {
    const env = options.env ?? process.env;
    const fromConfig = options.config?.auth?.secret?.trim();
    if (fromConfig) return fromConfig;
    const fromEnv = (env.AKOSO_AUTH_SECRET ?? env.BETTER_AUTH_SECRET ?? '').trim();
    if (fromEnv) return fromEnv;
    const file = options.file ?? authSecretPath();
    if (existsSync(file)) {
        const saved = readFileSync(file, 'utf8').trim();
        if (saved) return saved;
    }
    const secret = randomBytes(32).toString('hex');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${secret}\n`, { mode: 0o600 });
    try {
        chmodSync(file, 0o600);
    } catch {
        /* Windows: ACLs, not modes */
    }
    return secret;
}
