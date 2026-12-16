import { output } from '../output';
/** Autopilot controls, the foreground supervisor and manual verification. */

import { parseArgs } from 'node:util';
import { commitConfig, loadSettings, setConfigKey } from '@akoso/config';
import {
    acquireServiceLock,
    newConfigHistoryService,
    newSupervisor,
    telemetryFromSettings,
    verifyTask,
} from '@akoso/core';
import { isAppError, setProcessTitle } from '@akoso/shared';
import { builtins, resolveProject, usageError, withDatabase } from '../context';

function setAutopilot(argv: string[], on: boolean): number {
    const name = argv[0];
    if (!name) throw usageError(`usage: akoso ${on ? 'start' : 'pause'} <project>`);
    return withDatabase((db) => {
        const project = resolveProject(db, name);
        const updated = setConfigKey(project.repo, 'limits.autopilot', on, {
            history: newConfigHistoryService({ db }),
            actor: 'cli',
            project: project.project,
            action: 'set limits.autopilot',
        });
        const committed = commitConfig(project.repo);
        output.log(`Autopilot ${on ? 'on' : 'off'} for ${updated.project}${committed ? ' (config committed)' : ''}`);
        return 0;
    });
}

/** akoso start <project> — turn autopilot on and commit the config. */
export const start = (argv: string[]) => setAutopilot(argv, true);

/** akoso pause <project> — turn autopilot off and commit the config. */
export const pause = (argv: string[]) => setAutopilot(argv, false);

/** akoso supervise [--once] — run the supervisor in the foreground. */
export async function supervise(argv: string[]): Promise<number> {
    const { values } = parseArgs({
        args: argv,
        options: { once: { type: 'boolean' } },
    });
    setProcessTitle('supervisor');
    const registry = builtins();
    return withDatabase(async (db) => {
        const supervisor = newSupervisor({
            db,
            registry,
            bus: registry.bus,
            once: values.once,
            log: (line) => output.log(`${new Date().toTimeString().slice(0, 8)} ${line}`),
            telemetry: telemetryFromSettings(loadSettings()),
        });
        const lock = acquireServiceLock('supervisor');
        const stop = () => supervisor.stop();
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
        try {
            await supervisor.run();
        } finally {
            lock.release();
            process.off('SIGINT', stop);
            process.off('SIGTERM', stop);
        }
        return 0;
    });
}

/** akoso verify <task> [-p project] [--mock] — verify an already-built run. */
export async function verify(argv: string[]): Promise<number> {
    const { values, positionals } = parseArgs({
        args: argv,
        options: {
            project: { type: 'string', short: 'p' },
            mock: { type: 'boolean' },
        },
        allowPositionals: true,
    });
    const key = positionals[0];
    if (!key) throw usageError('usage: akoso verify <task> [-p project]');
    return withDatabase(async (db) => {
        const project = resolveProject(db, values.project);
        const registry = builtins();
        const mock = values.mock || process.env.AKOSO_MOCK === '1';
        try {
            const result = await verifyTask(
                {
                    db,
                    registry,
                    project,
                    bus: registry.bus,
                    telemetry: telemetryFromSettings(loadSettings()),
                },
                key,
                {
                    overrides: mock
                        ? {
                              builder: { runner: 'mock' },
                              verifier: { runner: 'mock' },
                              researcher: { runner: 'mock' },
                          }
                        : undefined,
                }
            );
            output.log(`${result.task}: ${result.state}${result.step ? ` (${result.step})` : ''}`);
            if (result.data.error) output.log(String(result.data.error).slice(0, 800));
            else if (result.data.issues) output.log(String(result.data.issues).slice(0, 800));
            if (result.artifactDir) output.log(`Run folder: ${result.artifactDir}`);
            return result.state === 'passed' ? 0 : 1;
        } catch (error) {
            if (isAppError(error, 'pipeline/failed')) throw usageError(error.message, 1);
            throw error;
        }
    });
}
