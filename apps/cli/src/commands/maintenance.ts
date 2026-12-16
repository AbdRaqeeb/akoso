/** `akoso prune`, `akoso backup` and `akoso restore`: local data retention and snapshots. */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadSettings } from '@akoso/config';
import {
    assertNoRunningServices,
    backupArchive,
    createRepositories,
    pruneRuns,
    restoreArchive,
    runningServiceNames,
} from '@akoso/core';
import { configDir, dataDir, dbPath, pidAlive, stateDir } from '@akoso/shared';
import { usageError, withDatabase } from '../context';
import { output } from '../output';

function formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GiB`;
}

/** akoso prune [--dry-run] [--json] — delete old run folders, then VACUUM the database. */
export function prune(argv: string[]): number {
    const { values } = parseArgs({
        args: argv,
        options: { 'dry-run': { type: 'boolean' }, json: { type: 'boolean' } },
    });
    const dryRun = values['dry-run'] === true;
    const settings = loadSettings();
    const report = withDatabase((db) =>
        pruneRuns({
            DB: db,
            keepDays: settings.retention.runs_days,
            keepPerTask: settings.retention.keep_last_per_task,
            dryRun,
            vacuum: true,
        })
    );
    if (values.json) {
        output.log(JSON.stringify(report, null, 2));
        return 0;
    }
    const verb = report.dryRun ? 'Would remove' : 'Removed';
    output.log(
        `${verb} ${report.removedRuns} run(s): ${report.removedFolders} folder(s), ${report.removedFiles} file(s), ${formatBytes(report.removedBytes)} older than ${report.keepDays} day(s); kept ${report.keptRuns} run(s)${report.vacuumed ? '; vacuumed the database' : ''}.`
    );
    output.log(`Runs folder: ${join(dataDir(), 'runs')}`);
    for (const decision of report.runs) {
        if (decision.action !== 'remove') continue;
        output.log(
            `  ${decision.project}/${decision.task} run ${decision.runId} (${formatBytes(decision.bytes)}): ${decision.artifactDir ?? '(no folder)'}`
        );
    }
    return 0;
}

/** akoso backup [path] [--json] — VACUUM INTO snapshot plus a tar.gz of the config directory. */
export function backup(argv: string[]): number {
    const { values, positionals } = parseArgs({
        args: argv,
        options: { json: { type: 'boolean' } },
        allowPositionals: true,
    });
    const outPath = positionals[0];
    const result = withDatabase((db) => backupArchive({ DB: db, configDir: configDir(), outPath, dataDir: dataDir() }));
    if (values.json) {
        output.log(JSON.stringify(result, null, 2));
        return 0;
    }
    output.log(`Backup written: ${result.path} (${formatBytes(result.sizeBytes)})`);
    output.log(`  database snapshot: ${formatBytes(result.dbBytes)} (consistent SQLite VACUUM INTO copy)`);
    output.log(`  config: ${result.configFiles} file(s) from ${configDir()}`);
    return 0;
}

function runningPreviewNames(): string[] {
    if (!existsSync(dbPath())) return [];
    try {
        return withDatabase((db) =>
            createRepositories(db)
                .preview.list()
                .filter((preview) => preview.pid && pidAlive(preview.pid))
                .map((preview) => `preview ${preview.project} (pid ${preview.pid})`)
        );
    } catch {
        return [];
    }
}

/** akoso restore <file> [--json] — restore a backup archive; refuses while any service is running. */
export function restore(argv: string[]): number {
    const { values, positionals } = parseArgs({
        args: argv,
        options: { json: { type: 'boolean' } },
        allowPositionals: true,
    });
    const archive = positionals[0];
    if (!archive) throw usageError('usage: akoso restore <file>');
    assertNoRunningServices(runningServiceNames({ stateDir: stateDir() }));
    const result = restoreArchive({
        archive,
        dbPath: dbPath(),
        configDir: configDir(),
        stateDir: stateDir(),
        extraServices: runningPreviewNames(),
    });
    if (values.json) {
        output.log(JSON.stringify(result, null, 2));
        return 0;
    }
    output.log(`Restored ${result.archive}`);
    output.log(`  database: ${result.dbPath} (${formatBytes(result.dbBytes)})`);
    output.log(`  config:   ${result.configDir} (${result.configFiles} file(s))`);
    return 0;
}
