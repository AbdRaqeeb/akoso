import { output } from '../output';
/** Autopilot controls, the foreground supervisor and manual verification. */

import { parseArgs } from 'node:util';
import { commitConfig, setConfigKey } from '@alakoso/config';
import { PipelineError, Supervisor, verifyTask } from '@alakoso/core';
import { setProcessTitle } from '@alakoso/shared';
import { builtins, resolveProject, UsageError, withDatabase } from '../context';

function setAutopilot(argv: string[], on: boolean): number {
    const name = argv[0];
    if (!name) throw new UsageError(`usage: alakoso ${on ? 'start' : 'pause'} <project>`);
    return withDatabase((db) => {
        const project = resolveProject(db, name);
        const updated = setConfigKey(project.repo, 'limits.autopilot', on);
        const committed = commitConfig(project.repo);
        output.log(`Autopilot ${on ? 'on' : 'off'} for ${updated.project}${committed ? ' (config committed)' : ''}`);
        return 0;
    });
}

/** alakoso start <project> — turn autopilot on and commit the config. */
export const start = (argv: string[]) => setAutopilot(argv, true);

/** alakoso pause <project> — turn autopilot off and commit the config. */
export const pause = (argv: string[]) => setAutopilot(argv, false);

/** alakoso supervise [--once] — run the supervisor in the foreground. */
export async function supervise(argv: string[]): Promise<number> {
    const { values } = parseArgs({
        args: argv,
        options: { once: { type: 'boolean' } },
    });
    setProcessTitle('supervisor');
    const registry = builtins();
    return withDatabase(async (db) => {
        const supervisor = new Supervisor({
            db,
            registry,
            bus: registry.bus,
            once: values.once,
            log: (line) => output.log(`${new Date().toTimeString().slice(0, 8)} ${line}`),
        });
        const stop = () => supervisor.stop();
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
        try {
            await supervisor.run();
        } finally {
            process.off('SIGINT', stop);
            process.off('SIGTERM', stop);
        }
        return 0;
    });
}

/** alakoso verify <task> [-p project] [--mock] — verify an already-built run. */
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
    if (!key) throw new UsageError('usage: alakoso verify <task> [-p project]');
    return withDatabase(async (db) => {
        const project = resolveProject(db, values.project);
        const registry = builtins();
        const mock = values.mock || process.env.ALAKOSO_MOCK === '1';
        try {
            const result = await verifyTask({ db, registry, project, bus: registry.bus }, key, {
                overrides: mock
                    ? {
                          builder: { runner: 'mock' },
                          verifier: { runner: 'mock' },
                          researcher: { runner: 'mock' },
                      }
                    : undefined,
            });
            output.log(`${result.task}: ${result.state}${result.step ? ` (${result.step})` : ''}`);
            if (result.data.error) output.log(String(result.data.error).slice(0, 800));
            else if (result.data.issues) output.log(String(result.data.issues).slice(0, 800));
            if (result.artifactDir) output.log(`Run folder: ${result.artifactDir}`);
            return result.state === 'passed' ? 0 : 1;
        } catch (error) {
            if (error instanceof PipelineError) throw new UsageError(error.message, 1);
            throw error;
        }
    });
}
