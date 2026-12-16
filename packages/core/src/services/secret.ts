/**
 * Per-project secrets (T32): validate env names, encrypt/decrypt with AES-GCM
 * via WebCrypto using `<config>/secret.key` (32 random bytes, mode 0600), and
 * mask secret values as `***` in logs and events.
 */

import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Database } from '@akoso/db';
import { appError, configDir, nowIso } from '@akoso/shared';
import { newSecretRepository } from '../repositories/secret';
import type {
    SecretMasker,
    SecretMetadata,
    SecretRepository,
    SecretService,
    SecretServiceInput,
    SecretValues,
    StoredSecret,
} from '../types/secret';

export const SECRET_KEY_FILE = 'secret.key';
export const MAX_SECRET_VALUE_BYTES = 64 * 1024;
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;
const hexKey = /^[0-9a-fA-F]{64}$/;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

/** Exact key path: `<config>/secret.key` (`configDir()`). */
export function secretKeyPath(): string {
    return join(configDir(), SECRET_KEY_FILE);
}

/** Validate and normalize a secret's environment variable name. */
export function validateSecretName(raw: string): string {
    const name = String(raw ?? '').trim();
    if (!name) throw appError('secret/invalid', 'secret name is required');
    if (name.length > 128) throw appError('secret/invalid', 'secret name is too long (max 128 characters)');
    if (!ENV_NAME.test(name)) {
        throw appError(
            'secret/invalid',
            `secret name "${name}" must start with an uppercase letter and use only A-Z, 0-9 and _`
        );
    }
    if (name.startsWith('AKOSO_')) {
        throw appError('secret/invalid', `secret name "${name}" is reserved: AKOSO_* names are set by Akoso`);
    }
    return name;
}

/** Validate a secret value (non-empty, no NUL, bounded size). */
export function validateSecretValue(value: string): string {
    if (typeof value !== 'string') throw appError('secret/invalid', 'secret value must be a string');
    if (!value) throw appError('secret/invalid', 'secret value must not be empty');
    if (value.includes('\0')) throw appError('secret/invalid', 'secret value must not contain a NUL byte');
    if (Buffer.byteLength(value, 'utf8') > MAX_SECRET_VALUE_BYTES) {
        throw appError('secret/invalid', `secret value is too long (max ${MAX_SECRET_VALUE_BYTES} bytes)`);
    }
    return value;
}

function parseKey(raw: string, path: string): Buffer {
    const text = raw.trim();
    if (!hexKey.test(text)) {
        throw appError('secret/key', `secret key at ${path} is invalid (expected 64 hex characters)`);
    }
    return Buffer.from(text, 'hex');
}

function readExistingKey(path: string): Buffer {
    if (!existsSync(path)) {
        throw appError('secret/key', `secret key file is missing at ${path}; restore it before reading secrets`);
    }
    try {
        chmodSync(path, 0o600);
    } catch {
        /* Windows: ACLs, not modes */
    }
    return parseKey(readFileSync(path, 'utf8'), path);
}

function ensureKey(path: string): Buffer {
    if (existsSync(path)) return readExistingKey(path);
    const dir = dirname(path);
    const hadDir = existsSync(dir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!hadDir) {
        try {
            chmodSync(dir, 0o700);
        } catch {
            /* Windows: ACLs, not modes */
        }
    }
    const keyHex = randomBytes(32).toString('hex');
    try {
        writeFileSync(path, `${keyHex}\n`, { mode: 0o600, flag: 'wx' });
        try {
            chmodSync(path, 0o600);
        } catch {
            /* Windows: ACLs, not modes */
        }
        return Buffer.from(keyHex, 'hex');
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') return readExistingKey(path);
        throw error;
    }
}

function view(buffer: Buffer): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(buffer.length);
    out.set(buffer);
    return out;
}

async function importKey(bytes: Buffer): Promise<CryptoKey> {
    return globalThis.crypto.subtle.importKey('raw', view(bytes), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function encryptValue(keyBytes: Buffer, value: string): Promise<{ ciphertext: string; iv: string }> {
    const iv = randomBytes(12);
    const key = await importKey(keyBytes);
    const encrypted = new Uint8Array(
        await globalThis.crypto.subtle.encrypt(
            { name: 'AES-GCM', iv: view(iv), tagLength: 128 },
            key,
            encoder.encode(value)
        )
    );
    return {
        // WebCrypto appends the 16-byte GCM auth tag to the ciphertext.
        ciphertext: Buffer.from(encrypted).toString('base64'),
        iv: Buffer.from(iv).toString('base64'),
    };
}

async function decryptValue(keyBytes: Buffer, secret: StoredSecret): Promise<string> {
    try {
        const iv = Buffer.from(secret.iv, 'base64');
        const ciphertext = Buffer.from(secret.ciphertext, 'base64');
        if (iv.length !== 12 || ciphertext.length < 16) throw new Error('bad ciphertext shape');
        const key = await importKey(keyBytes);
        const plain = await globalThis.crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: view(iv), tagLength: 128 },
            key,
            view(ciphertext)
        );
        return decoder.decode(new Uint8Array(plain));
    } catch {
        throw appError(
            'secret/decrypt',
            `could not decrypt secret "${secret.name}" in ${secret.project}: the secret key is wrong or the stored value is corrupted`
        );
    }
}

function valueList(values: SecretValues): string[] {
    const raw = Array.isArray(values) ? values : Object.values(values ?? {});
    const seen = new Set<string>();
    const out: string[] = [];
    for (const value of raw) {
        if (typeof value !== 'string' || value.length === 0 || seen.has(value)) continue;
        seen.add(value);
        out.push(value);
    }
    return out.sort((a, b) => b.length - a.length);
}

function maskWithList(text: string, list: string[]): string {
    if (!text || list.length === 0) return text;
    let out = text;
    for (const value of list) out = out.split(value).join('***');
    return out;
}

function maskDataWithList(value: unknown, list: string[], seen: WeakSet<object>): unknown {
    if (list.length === 0) return value;
    if (typeof value === 'string') return maskWithList(value, list);
    if (value === null || typeof value !== 'object') return value;
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    if (Array.isArray(value)) return value.map((item) => maskDataWithList(item, list, seen));
    if (value instanceof Date) return value;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        out[key] = maskDataWithList(item, list, seen);
    }
    return out;
}

/** Build a masker that replaces every secret value with `***`, longest value first. */
export function newSecretMasker(values: SecretValues): SecretMasker {
    const list = valueList(values);
    return {
        isEmpty: list.length === 0,
        text: (text) => maskWithList(text, list),
        data: (value) => maskDataWithList(value, list, new WeakSet()),
    };
}

/** Replace every non-empty secret value in `text` with `***` (longest first). */
export function maskSecretValues(text: string, values: SecretValues): string {
    return maskWithList(text, valueList(values));
}

/** Recursively replace secret values in strings inside a JSON-like value. */
export function maskSecretData(value: unknown, values: SecretValues): unknown {
    return maskDataWithList(value, valueList(values), new WeakSet());
}

export function newSecretService(input: SecretServiceInput): SecretService {
    const repo: SecretRepository = input.secrets;
    const keyFile = () => input.keyPath ?? secretKeyPath();

    function list(project: string): SecretMetadata[] {
        return repo.list(project.trim());
    }

    function get(project: string, name: string): SecretMetadata | undefined {
        const row = repo.get(project.trim(), name.trim());
        if (!row) return undefined;
        return {
            id: row.id,
            project: row.project,
            name: row.name,
            createdBy: row.createdBy,
            updatedBy: row.updatedBy,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
        };
    }

    async function set(args: { project: string; name: string; value: string; actor?: string | null }) {
        const project = args.project.trim();
        if (!project) throw appError('secret/invalid', 'secret needs a project');
        const name = validateSecretName(args.name);
        const value = validateSecretValue(args.value);
        const keyBytes = ensureKey(keyFile());
        const encrypted = await encryptValue(keyBytes, value);
        return repo.upsert({
            project,
            name,
            ciphertext: encrypted.ciphertext,
            iv: encrypted.iv,
            actor: args.actor ?? null,
            at: nowIso(),
        });
    }

    function remove(project: string, name: string): boolean {
        return repo.remove(project.trim(), name.trim());
    }

    async function resolveValues(project: string): Promise<Record<string, string>> {
        const rows = repo.listStored(project.trim());
        if (!rows.length) return {};
        const keyBytes = readExistingKey(keyFile());
        const values: Record<string, string> = {};
        for (const row of rows) values[row.name] = await decryptValue(keyBytes, row);
        return values;
    }

    return { list, get, set, remove, resolveValues };
}

/** Convenience factory over a database handle (CLI, pipeline helpers). */
export function newSecretServiceFromDb(input: { DB: Database; keyPath?: string }): SecretService {
    return newSecretService({
        secrets: newSecretRepository({ DB: input.DB }),
        ...(input.keyPath ? { keyPath: input.keyPath } : {}),
    });
}
