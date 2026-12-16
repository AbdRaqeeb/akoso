import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { newRunRepository, runAgentSession } from '@akoso/core';
import { dataDir } from '@akoso/shared';
import { builtins, resolveProject, usageError, withDatabase } from '../context';
import { output } from '../output';

const HELP = `Usage: akoso agent <runner> "prompt" [options]

Run one agent session by hand and watch its events. It works in the project's
repo (or --cwd) with the runner's usual permissions, so point it at a scratch
folder for experiments. The run, its events and its cost are recorded.

  -p, --project NAME   project (default: the repo you are in)
  --model M            model id or alias
  --role R             builder | verifier | researcher (default researcher)
  --cwd DIR            where the agent works (default: the project's repo)
  --timeout MIN        stop after this many minutes (default 10)`;

/** akoso agent <runner> "prompt": one ad-hoc session, printed live. */
export async function agent(argv: string[]): Promise<number> {
    const { values, positionals } = parseArgs({
        args: argv,
        options: {
            project: { type: 'string', short: 'p' },
            model: { type: 'string' },
            role: { type: 'string', default: 'researcher' },
            cwd: { type: 'string' },
            timeout: { type: 'string', default: '10' },
            help: { type: 'boolean', short: 'h' },
        },
        allowPositionals: true,
    });
    const [runnerId, prompt] = positionals;
    if (values.help || !runnerId || !prompt) {
        output.log(HELP);
        return values.help ? 0 : 2;
    }
    const minutes = Number(values.timeout);
    if (!(minutes > 0)) throw usageError(`not a number of minutes: ${values.timeout}`);
    const registry = builtins();
    const runner = registry.runner(runnerId);
    return withDatabase(async (db) => {
        const project = resolveProject(db, values.project);
        const runs = newRunRepository({ DB: db });
        const run = runs.create({ project: project.project, task: 'adhoc', state: 'running', step: values.role });
        const artifactDir = join(dataDir(), 'runs', project.project, String(run.id));
        db.run('UPDATE runs SET artifact_dir = ? WHERE id = ?', [artifactDir, run.id]);
        const controller = new AbortController();
        const stop = () => controller.abort();
        process.once('SIGINT', stop);
        output.log(
            `run ${run.id} · ${runner.id}${values.model ? ` · ${values.model}` : ''} · events in ${artifactDir}`
        );
        const result = await runAgentSession(db, {
            run,
            role: values.role as string,
            runner,
            model: values.model,
            prompt,
            cwd: values.cwd ?? project.repo,
            artifactDir,
            extraDirs: [],
            timeoutMs: minutes * 60_000,
            signal: controller.signal,
            host: { envScript: project.isolation.env_script || undefined },
            onEvent: (e) => output.log(`${e.kind.padEnd(5)} ${e.text}`),
        });
        process.off('SIGINT', stop);
        runs.update(run.id, { state: result.ok ? 'done' : 'failed', finished: true });
        if (result.finalText) output.log(`\n${result.finalText}`);
        if (result.error) output.error(`\n${result.error.kind}: ${result.error.message}`);
        return result.ok ? 0 : 1;
    });
}
