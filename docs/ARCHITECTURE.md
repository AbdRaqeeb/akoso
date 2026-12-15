# Architecture

## Layers

```
apps/cli, apps/server, apps/web        what you run and see
        │
packages/core                          issues, runs, pipeline, scheduler, supervisor,
        │                              Registry (adapters + plugins) and EventBus
        ├── packages/db                SQLite store and migrations
        └── packages/shared            paths, time, JSON, processes
        ▲
packages/adapter-sdk, plugin-sdk       stable interfaces, no dependencies on core
        ▲
adapters/*, plugins/*                  Claude, OpenCode, Codex, markdown, GitHub, …
```

Adapters and plugins depend only on the SDKs. That keeps them small, lets
them be published as separate packages, and means core can change without
breaking them. The SDKs carry an API version (`ADAPTER_API_VERSION`,
`PLUGIN_API_VERSION`); a plugin built for a newer API is refused with a clear message.

## Storage

One SQLite database per install (`~/.local/share/alakoso/alakoso.db`,
`ALAKOSO_DB` overrides). WAL mode lets the dashboard read while the scheduler
writes; writers wait up to 5 s for the lock. Migrations are numbered and
applied under `BEGIN IMMEDIATE`.

| In the database | On disk | In each repo (git) |
| --- | --- | --- |
| projects, issues, deps, labels, comments, runs, costs, activity, approvals | run artifacts: logs, events, diff, verify.md (path stored in `runs.artifact_dir`) | `.alakoso/config.json`, agent definitions, skills, goals |

## Runner adapters

A runner connects to an agent. Two shapes (`packages/adapter-sdk/src/runner.ts`):

- **CLI runner** (`defineCliRunner`): `command(req)` returns the executable and
  arguments; `parseLine(line)` turns output into events (`text`, `tool_call`,
  `usage`, `error`, `session`). Core's runner host does the spawning, login
  shell, env script, timeout, process-tree kill and logging, so a new CLI is
  about 100 lines.
- **Custom runner** (`defineRunner`): implement `start(req)` and return a
  stream of events plus a result. For HTTP services and the mock runner.

Each runner also has `checkEnv()` (shown in `alakoso doctor`), optional
`listModels()`, and capability flags (`resume`, `usage`, `streaming`).

## Task sources

`defineSource({ id, load, markDone? })` imports tasks from a plan file, a
folder, GitHub, Linear… into native issues. Native issues are the source of
truth; sources sync into them and write completion back.

## Plugins

A plugin module default-exports `definePlugin({ name, version, setup(ctx) })`.
In `setup` it can register runners and sources and subscribe to events:

```ts
import { definePlugin } from '@alakoso/plugin-sdk';

export default definePlugin({
    name: 'notify-on-merge',
    version: '1.0.0',
    setup(ctx) {
        ctx.on('merge.completed', async (e) => {
            await fetch(String(ctx.options.webhook), {
                method: 'POST',
                body: JSON.stringify({ text: `${e.project} merged ${e.task}` }),
            });
        });
    },
});
```

Plugins are listed in config as a package name or a file path, with
`options`. A plugin that fails to load, or whose handler throws, is reported
and never stops the rest. Later API versions add dashboard panels and HTTP routes.

## The board

Issue status drives the board columns: backlog, todo, in progress, in review,
done, with blocked shown as its own lane. Run states map onto them (building,
checking and fixing are in progress; verifying and passed are in review;
merged is done; needs-human is blocked), so cards move by themselves as agents work.
