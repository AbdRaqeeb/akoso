import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLogger } from '../src/log';

let dir: string;
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'alakoso-log-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('structured logger', () => {
    test('redacts tokens and secrets as [Redacted]', () => {
        const file = join(dir, 'log.ndjson');
        const logger = createLogger({ name: 'test', file, level: 'info' });
        logger.info({ authorization: 'Bearer secret-abc', cookie: 'session=xyz', token: 't-1', secretKey: 's' }, 'hi');
        const line = readFileSync(file, 'utf8');
        expect(line).toContain('[Redacted]');
        expect(line).not.toContain('secret-abc');
        expect(line).not.toContain('session=xyz');
    });
});
