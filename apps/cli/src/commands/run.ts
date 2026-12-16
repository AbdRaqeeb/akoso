import { parseArgs } from 'node:util';
import type { ResolvedProject } from '@akoso/config';
import { loadSettings } from '@akoso/config';
import {
    cleanTask,
    mergeTask,
    newIssueServiceFromDb,
    newRunRepository,
    type PipelineContext,
    type Run,
    runTask,
    telemetryFromSettings,
} from '@akoso/core';
import type { Database } from '@akoso/db';
import { humanDuration, isAppError } from '@akoso/shared';
import { builtins, resolveProject, usageError, withDatabase } from '../context';
import { output } from '../output';

function context(db: Database, project: ResolvedProject, signal?: AbortSignal): PipelineContext {
    const registry = builtins();
    return {
        db,
        registry,
        project,
        bus: registry.bus,
        signal,
        log: (line) => output.log(`${new Date().toTimeString().slice(0, 8)} ${line}`),
        telemetry: telemetryFromSettings(loadSettings()),
    };
}

function summary(run: Run): string {
    const cost = run.costUsd ? ` · $${run.costUsd.toFixed(2)}` : '';
    const lines = [`${run.task}: ${run.state}${run.step ? ` (${run.step})` : ''}${cost}`];
    if (run.state === 'passed') lines.push(`Merge it: akoso merge ${run.task} -p ${run.project}`);
    if (run.data.error) lines.push(String(run.data.error).slice(0, 800));
    else if (run.state === 'needs-human' && run.data.issues) lines.push(String(run.data.issues).slice(0, 800));
    if (run.artifactDir) lines.push(`Run folder: ${run.artifactDir}`);
    return lines.join('\n');
}

const failedState = (run: Run) => ['failed', 'needs-human', 'stopped'].includes(run.state);

async function guarded(fn: () => Promise<number>): Promise<number> {
    try {
        return await fn();
    } catch (error) {
        if (isAppError(error, 'pipeline/failed')) throw usageError(error.message, 1);
        throw error;
    }
}

/** akoso run [task] [-p project] [--mock] [--merge] [--fresh | --resume [--note N]] [--rounds N] */
export async function run(argv: string[]): Promise<number> {
    const { values, positionals } = parseArgs({
        args: argv,
        options: {
            project: { type: 'string', short: 'p' },
            mock: { type: 'boolean' },
            merge: { type: 'boolean' },
            'no-merge': { type: 'boolean' },
            fresh: { type: 'boolean' },
            resume: { type: 'boolean' },
            note: { type: 'string' },
            rounds: { type: 'string' },
        },
        allowPositionals: true,
    });
    if (values.fresh && values.resume) throw usageError('--fresh and --resume cannot be used together');
    const rounds = values.rounds === undefined ? undefined : Number(values.rounds);
    if (rounds !== undefined && !(rounds >= 0)) throw usageError(`not a number of fix rounds: ${values.rounds}`);
    return withDatabase((db) =>
        guarded(async () => {
            const project = resolveProject(db, values.project);
            let key = positionals[0];
            if (!key) {
                const next = newIssueServiceFromDb({ DB: db }).ready(project.project)[0];
                if (!next) {
                    output.log(`${project.project}: nothing ready to run`);
                    return 0;
                }
                key = next.key;
            }
            const controller = new AbortController();
            const stop = () => {
                output.log('stopping…');
                controller.abort();
            };
            process.once('SIGINT', stop);
            const mock = values.mock || process.env.AKOSO_MOCK === '1';
            const started = Date.now();
            const result = await runTask(context(db, project, controller.signal), key, {
                autoMerge: values.merge ? true : values['no-merge'] ? false : undefined,
                fresh: values.fresh,
                resume: values.resume,
                note: values.note,
                maxFixRounds: rounds,
                overrides: mock
                    ? { builder: { runner: 'mock' }, verifier: { runner: 'mock' }, researcher: { runner: 'mock' } }
                    : undefined,
            });
            process.off('SIGINT', stop);
            output.log(`\n${summary(result)}\nTook ${humanDuration((Date.now() - started) / 1000)}.`);
            return failedState(result) ? 1 : 0;
        })
    );
}

/** akoso merge <task> [-p project] [--force] */
export async function merge(argv: string[]): Promise<number> {
    const { values, positionals } = parseArgs({
        args: argv,
        options: { project: { type: 'string', short: 'p' }, force: { type: 'boolean' } },
        allowPositionals: true,
    });
    const key = positionals[0];
    if (!key) throw usageError('Usage: akoso merge <task> [-p project] [--force]');
    return withDatabase((db) =>
        guarded(async () => {
            const project = resolveProject(db, values.project);
            const result = await mergeTask(context(db, project), key, { force: values.force });
            output.log(summary(result));
            return result.state === 'merged' ? 0 : 1;
        })
    );
}

/** akoso clean <task> [-p project]: remove the worktree and branch, put the card back in To do. */
export function clean(argv: string[]): number {
    const { values, positionals } = parseArgs({
        args: argv,
        options: { project: { type: 'string', short: 'p' } },
        allowPositionals: true,
    });
    const key = positionals[0];
    if (!key) throw usageError('Usage: akoso clean <task> [-p project]');
    return withDatabase((db) => {
        const project = resolveProject(db, values.project);
        const removed = cleanTask(context(db, project), key);
        output.log(
            removed ? `${key}: worktree and branch removed; back in To do` : `${key}: nothing to remove; back in To do`
        );
        return 0;
    });
}

/** akoso runs [-p project] [--all] [--json] */
export function runs(argv: string[]): number {
    const { values } = parseArgs({
        args: argv,
        options: {
            project: { type: 'string', short: 'p' },
            all: { type: 'boolean' },
            json: { type: 'boolean' },
            limit: { type: 'string' },
        },
    });
    return withDatabase((db) => {
        const project = values.all ? undefined : resolveProject(db, values.project).project;
        const list = newRunRepository({ DB: db }).list({ project, limit: Number(values.limit ?? 20) });
        if (values.json) {
            output.log(JSON.stringify(list, null, 2));
            return 0;
        }
        if (!list.length) output.log('no runs yet');
        for (const r of list) {
            const cost = r.costUsd ? `$${r.costUsd.toFixed(2)}` : '';
            const when = r.startedAt.slice(0, 16).replace('T', ' ');
            output.log(
                `${String(r.id).padStart(4)}  ${r.project.padEnd(12)} ${r.task.padEnd(10)} ${r.state.padEnd(12)} ${(r.step ?? '').padEnd(22)} ${cost.padStart(7)}  ${when}`
            );
        }
        return 0;
    });
}
