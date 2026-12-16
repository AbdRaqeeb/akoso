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


## Core layers

`packages/core` is split into plain factories; there are no classes outside
`apps/web`. State lives in a closure, and each factory returns an object typed
by an interface in `packages/core/src/types/`.

- `repositories/` — SQL only, one module per table group:
  `issue` (issues, labels, deps), `run`, `cost`, `comment` and `activity`. Each
  takes `{ DB }` (the bun:sqlite `Database`) and exposes CRUD/query methods with
  no business rules. `createRepositories(DB)` builds all of them.
- `services/` — rules and workflows, composed over repositories and shared
  dependencies. `issue` and `run` add events, comments, workflow helpers and
  run-agent sessions; `sync` imports a task source into issues; `pipeline`
  runs a task (worktree → builder → checks → verifier → merge) with
  `newRunControl(ctx, run)`; `scheduler` exposes `newScheduler(load, opts)`
  returning `{ tick, run, stop, shutdown }`; `supervisor` exposes
  `newSupervisor(...)`. `createServices(repo, deps)` builds the common services.
- `types/` — entities, create/update/filter shapes, repository/service
  interfaces, and `errors.ts` helpers (`pipelineError`, `pipelineErrorKind`).
- `search` (FTS5 over issues, runs, comments and agents, triggers in schema v17)
  and `org` (manager trees, working/idle/paused status and current tasks over
  visible projects) follow the same repository/service split.

Supporting factories:

- `newRegistry()` builds the adapter/plugin registry and its `EventBus`;
  `newEventBus()` builds the event bus.
- `newIssueRepository({ DB })` / `newIssueService(repo, deps)` (or
  `newIssueServiceFromDb({ DB, bus })`) replace the old `Issues` class;
  `newRunRepository({ DB })` / `newRunService(repo)` replace `Runs`.
- The server mounts routes over these services (`createApplication`), and the
  CLI builds them per command.

## Errors

Errors are plain `Error`s carrying a stable `code`, made with
`appError(code, message, extra?)` from `packages/shared/src/errors.ts` and
checked with `isAppError(error, code?)`. There are no error subclasses.
Codes: `issue/not-found`, `issue/invalid`, `issue/conflict`,
`pipeline/failed` (with `extra.kind`), `config/invalid`, `git/failed`,
`db/schema-too-new`, `shell/missing-bash` and `cli/usage`. The server maps
codes to HTTP status in one place (`apps/server/src/lib/response.ts`):
`*/not-found` → 404, `*/conflict` → 409, `*/invalid` → 400, `*/unauthorized`
→ 401, anything else → 500.

## Adapter SDK

`packages/adapter-sdk` keeps `defineCliRunner`, `defineRunner` and
`defineSource` unchanged. `newEventChannel<T>()` returns a push-based async
queue `{ push, end, fail, [Symbol.asyncIterator] }`, used by the runner host
and custom runners to stream `RunnerEvent`s.

## Storage

One SQLite database per install (`~/.local/share/akoso/akoso.db`,
`AKOSO_DB` overrides). WAL mode lets the dashboard read while the scheduler
writes; writers wait up to 5 s for the lock. Migrations are numbered and
applied under `BEGIN IMMEDIATE`.

| In the database | On disk | In each repo (git) |
| --- | --- | --- |
| projects, issues, deps, labels, comments, runs, costs, activity, approvals | run artifacts: logs, events, diff, verify.md (path stored in `runs.artifact_dir`) | `.akoso/config.json`, agent definitions, skills, goals |

## Runner adapters

A runner connects to an agent. Two shapes (`packages/adapter-sdk/src/runner.ts`):

- **CLI runner** (`defineCliRunner`): `command(req)` returns the executable and
  arguments; `parseLine(line)` turns output into events (`text`, `tool_call`,
  `usage`, `error`, `session`). Core's runner host does the spawning, login
  shell, env script, timeout, process-tree kill and logging, so a new CLI is
  about 100 lines.
- **Custom runner** (`defineRunner`): implement `start(req)` and return a
  stream of events plus a result. For HTTP services and the mock runner.

Each runner also has `checkEnv()` (shown in `akoso doctor`), optional
`listModels()`, and capability flags (`resume`, `usage`, `streaming`).

A runner may declare `skillsDir`, the folder (relative to the working directory)
where its CLI reads SKILL.md folders. Akoso temporarily copies an agent's
`skills[]` there for the duration of each run and restores the worktree after:
Claude `.claude/skills`, OpenCode `.opencode/skills`, Codex `.codex/skills`,
Gemini `.gemini/skills`, Cursor `.cursor/skills`, and the mock runner
`.claude/skills`; the process and HTTP runners declare none (no sync).

Named agents can carry per-agent MCP servers in `.akoso/agents/<name>.md` as
`mcp: { <name>: { command, args, env } }`; templates roundtrip the same shape
(with `${secret:NAME}` references intact), sync stores it in `agents.mcp`
(schema v18) and the API/CLI/web expose server names. Core resolves
`${secret:NAME}` references from the project's secrets at spawn time into
`RunRequest.mcp` (never logging them; missing secrets fail with
`secret/not-found`). Runner adapters always include the internal `akoso mcp`
server and cannot have it overridden: Claude merges agent servers into
`<artifactDir>/akoso-mcp.json` (`mcpServers`, mode 0600) passed through
`--mcp-config`, while OpenCode writes `<artifactDir>/akoso-opencode.json`
(`$schema: "https://opencode.ai/config.json"`, `mcp` local entries with a
`command` array, `environment` and `enabled: true`, mode 0600) and sets
`OPENCODE_CONFIG` to that path. Other runners ignore `mcp` for now.

## Task sources

`defineSource({ id, load, markDone? })` imports tasks from a plan file, a
folder, GitHub, Linear… into native issues. Native issues are the source of
truth; sources sync into them and write completion back.

## Plugins

Plugin API v2 (`PLUGIN_API_VERSION = 2`) is a module default-exporting
`definePlugin({ id, name?, version, setup?, routes?, panels? })`. The registry
checks the API version exactly at load: plugins written for any other version
(or with no `apiVersion`) are refused with a clear message naming the plugin,
the declared version and the expected version.

In `setup(ctx)` a plugin can register runners and sources and subscribe to
events. Optional `routes(router, server)` registers Hono-style routes on a
sub-router mounted under `/api/plugins/<id>/`; handlers receive the normal
application `server` context (services, access, db, registry, bus, feed) and
still pass through the dashboard's authentication middleware. Optional
`panels: [{ id, title, placement: 'overview'|'card'|'project', url }]` expose
metadata at `GET /api/plugins` and render in the web as sandboxed iframes
(`sandbox="allow-scripts"`, no same-origin) served by the plugin's route.
Panel URLs are validated and normalised under `/api/plugins/<id>/...`.

```ts
import { definePlugin, pluginUser } from '@akoso/plugin-sdk';

export default definePlugin({
    id: 'notify-on-merge',
    name: 'Notify on merge',
    version: '1.0.0',
    panels: [{ id: 'overview', title: 'Merges', placement: 'overview', url: '/panels/overview' }],
    setup(ctx) {
        ctx.on('merge.completed', async (e) => {
            await fetch(String(ctx.options.webhook), {
                method: 'POST',
                body: JSON.stringify({ text: `${e.project} merged ${e.task}` }),
            });
        });
    },
    routes(router, server) {
        router.get('/hello', (c) => c.json({ message: 'ok', data: { projects: server.access.visibleProjects(pluginUser(c)).length } }));
    },
});
```

`plugins/example` is the built-in reference plugin (registered statically so
the compiled executable includes it) and demonstrates routes and all three
panel placements. Plugins are listed in config as a package name or a file
path, with `options`. A plugin that fails to load, or whose handler throws, is
reported and never stops the rest.

## The board

Issue status drives the board columns: backlog, todo, in progress, in review,
done, with blocked shown as its own lane. Run states map onto them (building,
checking and fixing are in progress; verifying and passed are in review;
merged is done; needs-human is blocked), so cards move by themselves as agents work.

## Telemetry

OpenTelemetry export is opt-in through `telemetry.otlp_endpoint` in global
`settings.json` (empty means disabled). `packages/core/src/services/telemetry.ts`
is a small OTLP/HTTP JSON exporter without the SDK: it buffers spans and metrics,
flushes in the background and at the end of run/verify/merge operations, posts
to `<endpoint>/v1/traces` and `/v1/metrics`, and only logs export failures.
`PipelineContext.telemetry` is threaded through the server, CLI, supervisor and
scheduler. Pipeline spans are `akoso.run`, `akoso.verify`, `akoso.merge` with
child `akoso.session`, `akoso.check` and `akoso.integration` spans; usage emits
`akoso.tokens.input`, `akoso.tokens.output`, `akoso.tokens.cache` and
`akoso.cost.usd` metrics. Export attributes are metadata only (project, task,
run id, role, agent, runner, model, state, counters), never prompts, output
text or secret values; status messages are masked and the client can mask
attribute strings too. Source layout: `types/telemetry.ts` holds the contracts
and `services/telemetry.ts` the closure-based factory (`newTelemetry`,
`telemetryFromSettings`).
