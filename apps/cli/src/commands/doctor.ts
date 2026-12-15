import { existsSync } from 'node:fs';
import { listProjects, readRawConfig } from '@alakoso/config';
import { dbInfo } from '@alakoso/db';
import { findBash } from '@alakoso/shared';
import { builtins, withDatabase } from '../context';
import { output } from '../output';

export async function doctor(): Promise<number> {
    let ok = true;
    const kib = (n: number) => `${Math.round(n / 1024)} KiB`;
    const db = dbInfo();
    if (db.error) {
        ok = false;
        output.log(`database   ERROR ${db.path}: ${db.error}`);
    } else {
        output.log(`database   ${db.path} (schema v${db.version}, ${db.journal}, ${kib(db.sizeBytes)})`);
    }
    output.log(`bun        ${Bun.version} (${process.platform}-${process.arch})`);
    const git = Bun.which('git');
    output.log(`git        ${git ?? 'MISSING'}`);
    if (!git) ok = false;
    try {
        output.log(`bash       ${Bun.which(findBash()) ?? findBash()}`);
    } catch (error) {
        ok = false;
        output.log(`bash       MISSING: ${error instanceof Error ? error.message : String(error)}`);
    }
    for (const runner of builtins().runners.values()) {
        const env = await runner.checkEnv();
        output.log(`runner     ${runner.id}: ${env.ok ? 'ok' : 'NOT READY'} ${env.location ?? ''}`.trimEnd());
        for (const problem of env.problems) output.log(`             ${problem}`);
    }
    if (!db.error) {
        const rows = withDatabase((d) => listProjects(d));
        output.log(`projects   ${rows.length}`);
        for (const row of rows) {
            const state = !existsSync(row.path)
                ? 'MISSING'
                : row.mode === 'track'
                  ? 'tracked'
                  : readRawConfig(row.path).exists
                    ? 'ok'
                    : 'no .alakoso/config.json';
            output.log(`  ${row.name}: ${state}  ${row.path}`);
        }
    }
    return ok ? 0 : 1;
}
