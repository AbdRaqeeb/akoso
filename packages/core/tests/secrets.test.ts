import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
    defineCliRunner,
    defineRunner,
    emptyUsage,
    newEventChannel,
    type RunnerEvent,
    type RunRequest,
} from '@akoso/adapter-sdk';
import { type Database, openDb } from '@akoso/db';
import { nowIso } from '@akoso/shared';
import {
    maskSecretData,
    maskSecretValues,
    newRunRepository,
    newSecretMasker,
    newSecretServiceFromDb,
    readEvents,
    runAgentSession,
    secretKeyPath,
} from '../src';

let root: string;
let saved: NodeJS.ProcessEnv;
let db: Database;

function addProject(name: string, path = root): void {
    const now = nowIso();
    db.run('INSERT INTO projects (name, path, created_at, updated_at) VALUES (?, ?, ?, ?)', [name, path, now, now]);
}

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-secrets-'));
    saved = { ...process.env };
    process.env.XDG_CONFIG_HOME = join(root, 'config');
    process.env.XDG_DATA_HOME = join(root, 'data');
    process.env.XDG_STATE_HOME = join(root, 'state');
    process.env.LOCALAPPDATA = join(root, 'local');
    db = openDb(join(root, 'test.db'));
    addProject('app');
    addProject('other');
});

afterEach(() => {
    db.close(true);
    process.env = saved;
    rmSync(root, { recursive: true, force: true });
});

async function rejectsWith(promise: Promise<unknown>, code: string): Promise<Error> {
    try {
        await promise;
    } catch (error) {
        expect((error as { code?: string }).code).toBe(code);
        return error as Error;
    }
    throw new Error(`expected rejection with ${code}`);
}

describe('secret crypto, key and service', () => {
    test('encrypts with AES-GCM, stores metadata only, roundtrips unicode and creates a 0600 key once', async () => {
        const service = newSecretServiceFromDb({ DB: db });
        // No key is created just by asking for an empty project's values.
        expect(await service.resolveValues('app')).toEqual({});
        expect(existsSync(secretKeyPath())).toBe(false);
        expect(secretKeyPath()).toBe(join(dirname(secretKeyPath()), 'secret.key'));

        const value = 'super-secret-🔐\nsecond line';
        const meta = await service.set({ project: 'app', name: 'API_KEY', value, actor: 'ada' });
        expect(meta).toMatchObject({
            project: 'app',
            name: 'API_KEY',
            createdBy: 'ada',
            updatedBy: 'ada',
        });
        expect(meta).not.toHaveProperty('value');
        expect(JSON.stringify(meta)).not.toContain(value);

        const keyPath = secretKeyPath();
        expect(existsSync(keyPath)).toBe(true);
        if (process.platform !== 'win32') {
            expect(statSync(keyPath).mode & 0o777).toBe(0o600);
            expect(statSync(dirname(keyPath)).mode & 0o777).toBe(0o700);
        }
        const keyBefore = readFileSync(keyPath, 'utf8');
        expect((await service.resolveValues('app')).API_KEY).toBe(value);
        expect(await service.resolveValues('other')).toEqual({});

        // Stored ciphertext is not plaintext; the 16-byte GCM tag is included.
        const row = db.query('SELECT ciphertext, iv FROM secrets').get() as { ciphertext: string; iv: string };
        expect(row.ciphertext).not.toContain('super-secret');
        expect(row.ciphertext).not.toContain('second line');
        expect(Buffer.from(row.iv, 'base64')).toHaveLength(12);
        expect(Buffer.from(row.ciphertext, 'base64').length).toBe(Buffer.byteLength(value, 'utf8') + 16);

        const listed = service.list('app');
        expect(listed).toHaveLength(1);
        expect(listed[0]).toMatchObject({ id: meta.id, project: 'app', name: 'API_KEY' });
        expect(JSON.stringify(listed)).not.toContain('super-secret');

        // Upsert keeps id/creation data, updates value/updatedBy, keeps the key file.
        const updated = await service.set({ project: 'app', name: 'API_KEY', value: 'new-value-123', actor: 'bob' });
        expect(updated.id).toBe(meta.id);
        expect(updated.createdAt).toBe(meta.createdAt);
        expect(updated.createdBy).toBe('ada');
        expect(updated.updatedBy).toBe('bob');
        expect(readFileSync(keyPath, 'utf8')).toBe(keyBefore);
        expect((await service.resolveValues('app')).API_KEY).toBe('new-value-123');

        // Same name in another project is independent.
        await service.set({ project: 'other', name: 'API_KEY', value: 'other-value' });
        expect(await service.resolveValues('other')).toEqual({ API_KEY: 'other-value' });
        expect(service.list('app').map((s) => s.name)).toEqual(['API_KEY']);
        expect(service.remove('app', 'API_KEY')).toBe(true);
        expect(service.remove('app', 'API_KEY')).toBe(false);
        expect(service.list('app')).toEqual([]);
    });

    test('validates names and values', async () => {
        const service = newSecretServiceFromDb({ DB: db });
        for (const name of ['api_key', '1KEY', 'BAD-NAME', '', 'A B', 'AKOSO_SECRET', 'AKOSO_']) {
            const error = await rejectsWith(
                service.set({ project: 'app', name, value: 'value-123' }),
                'secret/invalid'
            );
            expect(error.message.length).toBeGreaterThan(0);
        }
        for (const value of ['', 'bad\0value', 'x'.repeat(65 * 1024 + 1)]) {
            await rejectsWith(service.set({ project: 'app', name: 'VALID_NAME', value }), 'secret/invalid');
        }
        expect(service.list('app')).toEqual([]);
    });

    test('fails clearly on a corrupt key, wrong key and tampered ciphertext', async () => {
        const service = newSecretServiceFromDb({ DB: db });
        await service.set({ project: 'app', name: 'API_KEY', value: 'secret-value-123' });
        const keyPath = secretKeyPath();
        const goodKey = readFileSync(keyPath, 'utf8');

        writeFileSync(keyPath, 'not-a-valid-key');
        const corrupt = await rejectsWith(service.resolveValues('app'), 'secret/key');
        expect(corrupt.message).toContain('invalid');
        await rejectsWith(service.set({ project: 'app', name: 'NEW_KEY', value: 'v' }), 'secret/key');

        writeFileSync(keyPath, `${randomBytes(32).toString('hex')}\n`);
        const wrong = await rejectsWith(service.resolveValues('app'), 'secret/decrypt');
        expect(wrong.message).toContain('could not decrypt secret "API_KEY"');

        writeFileSync(keyPath, goodKey);
        db.run('UPDATE secrets SET ciphertext = ? WHERE name = ?', [
            Buffer.from('tampered-ciphertext-with-bad-tag').toString('base64'),
            'API_KEY',
        ]);
        const tampered = await rejectsWith(service.resolveValues('app'), 'secret/decrypt');
        expect(tampered.message).toContain('could not decrypt secret "API_KEY"');
    });
});

describe('secret masking helpers', () => {
    test('replaces values longest first, ignores empty values, and masks nested data', () => {
        const values = { SHORT: 'abc', LONG: 'abcde', EMPTY: '' };
        expect(maskSecretValues('prefix abcde abc suffix', values)).toBe('prefix *** *** suffix');
        expect(maskSecretValues('unchanged text', values)).toBe('unchanged text');
        expect(maskSecretValues('emoji 🔐 here', { EMOJI: '🔐' })).toBe('emoji *** here');
        expect(maskSecretValues('nested abcde', ['abc', 'abcde'])).toBe('nested ***');
        const data = maskSecretData(
            { command: 'curl -H "Bearer abcde"', count: 2, list: ['abc', { deep: 'abcde' }], ok: true },
            values
        );
        expect(data).toEqual({
            command: 'curl -H "Bearer ***"',
            count: 2,
            list: ['***', { deep: '***' }],
            ok: true,
        });
        const masker = newSecretMasker(values);
        expect(masker.isEmpty).toBe(false);
        expect(masker.text('abcde/abc')).toBe('***/***');
        expect(newSecretMasker({}).isEmpty).toBe(true);
    });
});

describe('secret injection and masking in runs', () => {
    const SECRET = 's3cr3t-Token-123';

    test('injects project secrets into custom runner env and masks events, results and errors', async () => {
        await newSecretServiceFromDb({ DB: db }).set({ project: 'app', name: 'MY_SECRET', value: SECRET });
        let seen: RunRequest | undefined;
        const runner = defineRunner({
            id: 'recording',
            displayName: 'Recording',
            capabilities: { resume: false, usage: false, streaming: true },
            checkEnv: async () => ({ ok: true, location: 'test', problems: [] }),
            start(req) {
                seen = req;
                const channel = newEventChannel<RunnerEvent>();
                queueMicrotask(() => {
                    channel.push({
                        type: 'tool_call',
                        name: 'Bash',
                        summary: `echo ${SECRET}`,
                        input: { command: `curl -H "Authorization: Bearer ${SECRET}"` },
                    });
                    channel.push({ type: 'text', text: `leaked ${SECRET} and non-secret text` });
                    channel.push({ type: 'error', kind: 'other', message: `bad token ${SECRET}` });
                    channel.push({ type: 'log', text: `line with ${SECRET}` });
                    channel.end();
                });
                return {
                    events: channel,
                    result: Promise.resolve({
                        ok: false,
                        exitCode: 1,
                        finalText: `final ${SECRET}`,
                        usage: emptyUsage(),
                        error: { kind: 'other', message: `failed with ${SECRET}` },
                    }),
                    stop() {},
                };
            },
        });
        const runs = newRunRepository({ DB: db });
        const artifactDir = join(root, 'run');
        const run = runs.create({ project: 'app', task: 'T-1', state: 'building', artifactDir });
        const seenEvents: string[] = [];
        const result = await runAgentSession(db, {
            run,
            role: 'builder',
            runner,
            prompt: 'go',
            cwd: root,
            artifactDir,
            timeoutMs: 5000,
            onEvent: (event) => seenEvents.push(JSON.stringify(event)),
        });

        expect(seen?.env.MY_SECRET).toBe(SECRET);
        expect(seen?.env.AKOSO_PROJECT).toBe('app');
        expect(seen?.env.AKOSO_TASK).toBe('T-1');
        expect(seen?.env.AKOSO_ROLE).toBe('builder');

        expect(result.ok).toBe(false);
        expect(result.finalText).toBe('final ***');
        expect(result.error?.message).toBe('failed with ***');

        const raw = readFileSync(join(artifactDir, 'events.ndjson'), 'utf8');
        expect(raw).not.toContain(SECRET);
        expect(raw).toContain('***');
        const events = readEvents(artifactDir);
        expect(JSON.stringify(events)).not.toContain(SECRET);
        const tool = events.find((event) => event.kind === 'tool');
        expect(tool?.text).toBe('echo ***');
        expect(tool?.detail).toEqual({ tool: 'Bash', input: { command: 'curl -H "Authorization: Bearer ***"' } });
        expect(events.find((event) => event.kind === 'say')?.text).toBe('leaked *** and non-secret text');
        expect(seenEvents.join('\n')).not.toContain(SECRET);
    });

    test('masks CLI role logs, streamed log events and classified errors', async () => {
        await newSecretServiceFromDb({ DB: db }).set({ project: 'app', name: 'MY_SECRET', value: SECRET });
        const runner = defineCliRunner({
            id: 'echo-cli',
            displayName: 'Echo CLI',
            capabilities: { resume: false, usage: false, streaming: false },
            checkEnv: async () => ({ ok: true, location: 'test', problems: [] }),
            command: () => ({
                bin: 'bash',
                args: ['-c', `echo "visible $MY_SECRET"; echo "invalid api key $MY_SECRET"; exit 1`],
            }),
            parseLine: (line) => [{ type: 'log', text: line }],
        });
        const runs = newRunRepository({ DB: db });
        const artifactDir = join(root, 'cli-run');
        const run = runs.create({ project: 'app', task: 'T-2', state: 'building', artifactDir });
        const result = await runAgentSession(db, {
            run,
            role: 'builder',
            runner,
            prompt: 'go',
            cwd: root,
            artifactDir,
            timeoutMs: 5000,
            host: { login: false },
        });

        expect(result.ok).toBe(false);
        expect(result.error?.kind).toBe('auth');
        expect(result.error?.message).toContain('***');
        expect(result.error?.message).not.toContain(SECRET);
        const log = readFileSync(join(artifactDir, 'builder.log'), 'utf8');
        expect(log).toContain('visible ***');
        expect(log).not.toContain(SECRET);
        const eventsRaw = readFileSync(join(artifactDir, 'events.ndjson'), 'utf8');
        expect(eventsRaw).toContain('***');
        expect(eventsRaw).not.toContain(SECRET);
        expect(JSON.stringify(readEvents(artifactDir))).not.toContain(SECRET);
    });

    test('project secret names cannot be AKOSO_* and explicit env wins over secrets', async () => {
        const service = newSecretServiceFromDb({ DB: db });
        await rejectsWith(service.set({ project: 'app', name: 'AKOSO_PROJECT', value: 'evil' }), 'secret/invalid');
        await service.set({ project: 'app', name: 'MY_SECRET', value: SECRET });
        let env: Record<string, string> | undefined;
        const runner = defineRunner({
            id: 'env-recorder',
            displayName: 'Env recorder',
            capabilities: { resume: false, usage: false, streaming: false },
            checkEnv: async () => ({ ok: true, location: 'test', problems: [] }),
            start(req) {
                env = req.env;
                const channel = newEventChannel<RunnerEvent>();
                channel.end();
                return {
                    events: channel,
                    result: Promise.resolve({ ok: true, exitCode: 0, finalText: '', usage: emptyUsage() }),
                    stop() {},
                };
            },
        });
        const artifactDir = join(root, 'env-run');
        const run = newRunRepository({ DB: db }).create({
            project: 'app',
            task: 'T-3',
            state: 'building',
            artifactDir,
        });
        await runAgentSession(db, {
            run,
            role: 'builder',
            runner,
            prompt: 'go',
            cwd: root,
            artifactDir,
            timeoutMs: 5000,
            env: { MY_SECRET: 'explicit-value' },
        });
        expect(env?.MY_SECRET).toBe('explicit-value');
        expect(env?.AKOSO_PROJECT).toBe('app');
    });
});
