import { existsSync } from 'node:fs';
import { listProjects, readRawConfig } from '@alakoso/config';
import { dbInfo } from '@alakoso/db';
import { findBash } from '@alakoso/shared';
import { builtins, withDatabase } from '../context';

export async function doctor(): Promise<number> {
    let ok = true;
    const kib = (n: number) => `${Math.round(n / 1024)} KiB`;
    const db = dbInfo();
    if (db.error) {
        ok = false;
        console.log(`database   ERROR ${db.path}: ${db.error}`);
    } else {
        console.log(`database   ${db.path} (schema v${db.version}, ${db.journal}, ${kib(db.sizeBytes)})`);
    }
    console.log(`bun        ${Bun.version} (${process.platform}-${process.arch})`);
    const git = Bun.which('git');
    console.log(`git        ${git ?? 'MISSING'}`);
    if (!git) ok = false;
    try {
        console.log(`bash       ${Bun.which(findBash()) ?? findBash()}`);
    } catch (error) {
        ok = false;
        console.log(`bash       MISSING: ${error instanceof Error ? error.message : String(error)}`);
    }
    for (const runner of builtins().runners.values()) {
        const env = await runner.checkEnv();
        console.log(`runner     ${runner.id}: ${env.ok ? 'ok' : 'NOT READY'} ${env.location ?? ''}`.trimEnd());
        for (const problem of env.problems) console.log(`             ${problem}`);
    }
    if (!db.error) {
        const rows = withDatabase((d) => listProjects(d));
        console.log(`projects   ${rows.length}`);
        for (const row of rows) {
            const state = !existsSync(row.path)
                ? 'MISSING'
                : row.mode === 'track'
                  ? 'tracked'
                  : readRawConfig(row.path).exists
                    ? 'ok'
                    : 'no .alakoso/config.json';
            console.log(`  ${row.name}: ${state}  ${row.path}`);
        }
    }
    return ok ? 0 : 1;
}
