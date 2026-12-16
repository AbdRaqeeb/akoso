import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { newAgentTools, newRunRepository, runAgentSession, runIsWaiting } from '@akoso/core';
import { dataDir } from '@akoso/shared';
import { builtins, resolveProject, usageError, withDatabase } from '../context';
import { output } from '../output';

const HELP = `Usage: akoso agent <runner> "prompt" [options]
       akoso agent issue new "title" [options]
       akoso agent comment "text"
       akoso agent block KEY
       akoso agent ask "question"

Run one agent session by hand and watch its events. It works in the project's
repo (or --cwd) with the runner's usual permissions, so point it at a scratch
folder for experiments. The run, its events and its cost are recorded.

Inside a run (AKOSO_PROJECT, AKOSO_TASK and AKOSO_RUN_ID set), the tools talk to
the current task: file a follow-up issue, comment on its thread, mark it blocked
by another issue, or ask a person a question (which pauses the run).

  -p, --project NAME   project (default: the repo you are in)
  --model M            model id or alias
  --role R             builder | verifier | researcher (default researcher)
  --cwd DIR            where the agent works (default: the project's repo)
  --timeout MIN        stop after this many minutes (default 10)

Tool options:
  akoso agent issue new "title" [--body TEXT] [--blocks KEY]... [--label L]... [--json]
      Files a follow-up issue in the current project, with --blocks marking it
      blocked by each KEY (repeatable; labels and keys may be comma-separated).
  akoso agent comment "text" [--json]
      Posts on the current task's thread as the agent.
  akoso agent block KEY [--json]
      Marks the current task as blocked by KEY.
  akoso agent ask "question" [--json]
      Posts the question on the thread and pauses the run until a person replies.`;

const TOOL_COMMANDS = new Set(['issue', 'comment', 'block', 'ask']);

function agentTool(command: string, argv: string[]): number {
    return withDatabase((db) => {
        const tools = newAgentTools({ DB: db });
        switch (command) {
            case 'issue': {
                const [sub, ...rest] = argv;
                if (sub !== 'new') throw usageError('usage: akoso agent issue new "title" [options]');
                const { values, positionals } = parseArgs({
                    args: rest,
                    options: {
                        body: { type: 'string' },
                        blocks: { type: 'string', multiple: true },
                        label: { type: 'string', multiple: true },
                        json: { type: 'boolean' },
                    },
                    allowPositionals: true,
                });
                const title = positionals.join(' ');
                if (!title) throw usageError('usage: akoso agent issue new "title" [options]');
                const created = tools.newIssue({
                    title,
                    body: values.body,
                    blocks: values.blocks,
                    labels: values.label,
                });
                if (values.json) output.log(JSON.stringify(created, null, 2));
                else output.log(`Created ${created.key}: ${created.title}`);
                return 0;
            }
            case 'comment': {
                const { values, positionals } = parseArgs({
                    args: argv,
                    options: { json: { type: 'boolean' } },
                    allowPositionals: true,
                });
                const text = positionals.join(' ');
                if (!text) throw usageError('usage: akoso agent comment "text"');
                const made = tools.comment(text);
                const ctx = tools.context();
                if (values.json) output.log(JSON.stringify(made, null, 2));
                else output.log(`Commented on ${ctx.task}`);
                return 0;
            }
            case 'block': {
                const { values, positionals } = parseArgs({
                    args: argv,
                    options: { json: { type: 'boolean' } },
                    allowPositionals: true,
                });
                const key = positionals[0];
                if (!key) throw usageError('usage: akoso agent block KEY');
                const updated = tools.block(key);
                if (values.json) output.log(JSON.stringify(updated, null, 2));
                else output.log(`${updated.key} is blocked by ${key}`);
                return 0;
            }
            case 'ask': {
                const { values, positionals } = parseArgs({
                    args: argv,
                    options: { json: { type: 'boolean' } },
                    allowPositionals: true,
                });
                const question = positionals.join(' ');
                if (!question) throw usageError('usage: akoso agent ask "question"');
                const result = tools.ask(question);
                if (values.json) output.log(JSON.stringify(result, null, 2));
                else output.log(`Asked on ${result.run.task}; run ${result.run.id} is waiting for a reply`);
                return 0;
            }
            default:
                throw usageError(`unknown agent tool: ${command}`);
        }
    });
}

/** akoso agent <runner> "prompt" | agent issue|comment|block|ask … */
export async function agent(argv: string[]): Promise<number> {
    const [first] = argv;
    if (first && TOOL_COMMANDS.has(first)) return agentTool(first, argv.slice(1));
    if (first === 'help') {
        output.log(HELP);
        return 0;
    }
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
        const waiting = runIsWaiting(db, run.id);
        if (!waiting) runs.update(run.id, { state: result.ok ? 'done' : 'failed', finished: true });
        if (result.finalText) output.log(`\n${result.finalText}`);
        if (result.error) output.error(`\n${result.error.kind}: ${result.error.message}`);
        if (waiting) output.log('\nwaiting for a reply');
        return result.ok || waiting ? 0 : 1;
    });
}
