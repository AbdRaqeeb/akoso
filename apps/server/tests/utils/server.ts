import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '@alakoso/db';
import { createApplication } from '../../src/app';
import { newChangeFeed } from '../../src/changes';

/** A test app over a temp database, plus a JSON `call` helper. */
export function newTestServer(options: { token?: () => string } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'alakoso-api-'));
    const db = openDb(join(dir, 'api.db'));
    const feed = newChangeFeed(db, 50);
    const { app } = createApplication({
        db,
        feed,
        version: '0.0.0-test',
        token: options.token ?? (() => ''),
    });

    async function call(method: string, path: string, json?: unknown) {
        const res = await app.request(path, {
            method,
            headers: json === undefined ? {} : { 'content-type': 'application/json' },
            body: json === undefined ? undefined : JSON.stringify(json),
        });
        // biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON payloads
        const body = (await res.json().catch(() => ({}))) as { message?: string; data?: any };
        return { status: res.status, body };
    }

    return {
        dir,
        db,
        feed,
        app,
        call,
        close() {
            feed.stop();
            db.close();
        },
    };
}
