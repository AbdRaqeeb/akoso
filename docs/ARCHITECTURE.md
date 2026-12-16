# Architecture

Akoso 1.0 is a Bun TypeScript monorepo: one SQLite database per install, a Hono
HTTP API and React dashboard, and one compiled executable per platform for the
CLI/dashboard/services. Core is written as plain factories (no classes outside
`apps/web`), with interfaces in `types/`.

## Layers

```
apps/cli, apps/server, apps/web, apps/mcp   what you run and see
        │
packages/core                                issues, runs, pipeline, scheduler,
        │                                    supervisor, search, org, budgets,
        │                                    approvals, templates, telemetry,
        │                                    Registry (adapters + plugins), EventBus
        ├── packages/db                      SQLite store and migrations
        ├── packages/shared                  paths, time, process, errors, logger, cron
        ├── packages/config                  project/settings/agent config, history
        └── packages/git                     worktrees, merges, conflict reset, push
packages/auth                                better-auth users, workspaces, API keys
        │
packages/adapter-sdk, plugin-sdk             stable interfaces, no dependency on core
        ▲
adapters/*, plugins/*                        Claude, OpenCode, Codex, Gemini, Cursor,
                                             process, HTTP, mock; markdown/files/GitHub
```

Adapters and plugins depend only on the SDKs. That keeps them small, lets
them be published as separate packages, and means core can change without
breaking them. The SDKs carry an API version (`ADAPTER_API_VERSION`,
`PLUGIN_API_VERSION`); a plugin built for any other plugin API version is
refused with a clear message naming the plugin, its declared version and the
expected version.

## Core layers

`packages/core` is split into closure-based factories typed by interfaces in
`packages/core/src/types/`.

- `repositories/` — SQL only, one module per table group: `issue` (issues,
  labels, deps), `run`, `cost`, `comment`, `activity`, `approval`, `agent`,
  `agent-session`, `goal`, `routine`, `budget`, `portfolio`, `chat`, `preview`,
  `secret`, `config-history`, `access` (workspaces, users, membership), `search`
  (FTS5) and `maintenance`. Each takes `{ DB }` (bun:sqlite `Database`) and has
  no business rules. `createRepositories(DB)` builds all of them.
- `services/` — rules and workflows: `issue`, `run`, `agent`, `agent-session`,
  `agent-tools`, `skills`, `secret`, `cost`, `budget`, `approval`, `goal`,
  `plan`, `heartbeat`, `routine`, `portfolio`, `org`, `search`, `sync`,
  `pipeline`, `conflict`, `preview`, `chat`, `sessions`, `diagnosis`,
  `maintenance`, `push-state`, `questions`, `config-history`, `access`,
  `template`, `telemetry`, `mcp`, `scheduler` (`newScheduler(load, opts)`) and
  `supervisor` (`newSupervisor(...)`). `createServices(repo, deps)` builds the
  common services.
- `registry.ts`, `events.ts`, `runner-host.ts` — adapter/plugin registry, event
  bus and CLI runner process host (login shell, env script, timeout, process
  tree kill, logging, pipe events, MCP/skills handling).
- `pipeline/` — prompts (`prompts.ts`) and step helpers. `pipeline.ts` runs one
  task from brief → research → build → checks → verify → fix rounds → integration
  gate → merge → push with `newRunControl(ctx, run)`.
- `search` (FTS5 over issues, runs, comments and agents; schema v17 triggers)
  and `org` (manager trees, working/idle/paused status, current tasks over
  visible projects) follow the same repository/service split.

## Server

`apps/server/src/app.ts` exposes `createApplication(opts)` and `startServer`.
Routes live in `src/api/<name>.ts`; each exports
`<name>HttpService(server).register<Name>Routes(router)`. JSON bodies are
always `{ message, data }` (`src/lib/response.ts`), and errors map by code in
`statusForCode`: `*/not-found` → 404, `*/conflict` → 409, `*/forbidden` → 403,
`*/disabled` → 409, `*/invalid` → 400, `*/unauthorized` → 401, otherwise 500.

Commands reach the same services directly over SQLite (`apps/cli/src/context.ts`
registers built-in adapters, opens the database and builds the services per
command; `akoso ui` loads configured plugins from settings, including the
statically imported `plugins/example` only when it is listed). The CLI's user-facing output goes through
`apps/cli/src/output.ts`; backend logs are structured pino JSON lines from
`@akoso/shared` (never `console.*`).

## Errors and logging

Errors are plain `Error`s carrying a stable `code`, made with
`appError(code, message, extra?)` from `packages/shared/src/errors.ts` and
checked with `isAppError(error, code?)`. There are no error subclasses. There
is no `class` in backend code; state lives in closures and types are interfaces.
Logs use the pino logger with context (`{ project, task, runId }`); CLI output
for people uses `output.log/error/warn`.

## Storage (schema v18)

One SQLite database per install (`~/.local/share/akoso/akoso.db`, Windows
`%LOCALAPPDATA%\akoso\akoso.db`, `AKOSO_DB` overrides). WAL mode lets the
dashboard read while the scheduler writes; writers wait up to 5 s for the lock.
Migrations are numbered, applied under `BEGIN IMMEDIATE`, and a database newer
than the binary is refused; never edit a shipped migration.

| In the database (SQLite) | On disk | In each repo (git) |
| --- | --- | --- |
| projects, issues/deps/labels, comments, runs, costs, activity, approvals, agents, agent_sessions, goals, routines, budgets, portfolios, secrets, config_history, previews, chat_messages/chat_state, users/workspaces/members/invitations/API keys, FTS5 indexes | run artifacts (`brief.md`, logs, `events.ndjson`, `diff.patch`, `verify.md`; path in `runs.artifact_dir`), chat logs, preview logs, backups, pid locks/state | `.akoso/config.json`, `.akoso/agents/*.md`, `.akoso/skills/*/SKILL.md`; task files such as `docs/PLAN.md`; legacy `.agent/config.json` is read as a fallback |

Install-wide settings and small per-user files live in the config folder
(`~/.config/akoso`, Windows `%LOCALAPPDATA%\akoso` unless the `XDG_*`
variables override it): `settings.json`,
`auth-secret`, `secret.key`, `ui-token`, shared `skills/` and `templates/`.
Big output always stays on disk in the run artifact folder; the database stores
the path.

## Auth and access

`packages/auth` configures better-auth on the same SQLite database (tables are
created by Akoso migrations) with email/password, sessions, workspaces
(better-auth organizations), admin and API-key plugins, and social providers
when configured. `apps/server/src/api/middlewares/auth.ts` authenticates each
request from a session cookie (`akoso_session`) or `Authorization: Bearer <key>`;
loopback requests with no session act as the instance admin when
`auth.local_bypass` is on, while a non-loopback first run requires the one-time
setup code printed by `akoso ui` (`setup-code` in the state folder). The legacy
shared token (`ui-token`, cookie/`?token=`/`AKOSO_TOKEN`) works only before
setup. Invites last 7 days, password resets 1 hour, and the default email
sender logs the message.

Every project route checks access through `AccessService` (`can`/`assertCan`)
and lists filter to `visibleProjects(user)`; a hidden project returns 404.
Roles are per-project `owner`, `member`, `viewer`, plus the instance `admin`.

## Runner adapters

A runner connects to an agent. Two shapes (`packages/adapter-sdk/src/runner.ts`):

- **CLI runner** (`defineCliRunner`): `command(req)` returns the executable and
  arguments; `parseLine(line)` turns output into events (`text`, `tool_call`,
  `usage`, `error`, `session`). Core's runner host does spawning, login shell,
  env script, timeout, process-tree kill and logging. Built-ins:
  `claude`, `opencode`, `codex`, `gemini`, `cursor`.
- **Custom runner** (`defineRunner`): implement `start(req)` and return a stream
  of events plus a result. Built-ins: `process` (spawns a command), `http`
  (POSTs JSON and reads SSE) and `mock` (tests/dry runs).

Each runner has `checkEnv()` (shown by `akoso doctor`), optional
`listModels()`, and capability flags (`resume`, `usage`, `streaming`). A runner
may declare `skillsDir`; core copies an agent's `skills[]` there for the
duration of each run and restores the worktree afterwards (Claude
`.claude/skills`, OpenCode `.opencode/skills`, Codex `.codex/skills`, Gemini
`.gemini/skills`, Cursor `.cursor/skills`, mock `.claude/skills`; process/HTTP
declare none).

Task sources implement `defineSource({ id, load, markDone? })`: `markdown`
(`docs/PLAN.md`), `files` and `github`. Sources sync into native issues (source
of truth) and completion writes back.

## Secrets and per-agent MCP

`<config>/secret.key` is a random 32-byte key (mode 0600); values are encrypted
with AES-GCM via WebCrypto (12-byte random IV) and stored per project in the
`secrets` table. Names are env-style (`A-Z`, digits, `_`, not `AKOSO_*`).
Secrets are injected into agent spawns with lower precedence than explicit
session env/internal `AKOSO_*`, and masked as `***` in logs, events, streamed
output, chat transcripts, run results and pino error messages. Secrets are
never returned by APIs or exported in templates.

Named agents can carry per-agent MCP servers in `.akoso/agents/<name>.md` as
`mcp: { <name>: { command, args, env } }`; templates roundtrip the same shape
(with `${secret:NAME}` references intact), sync stores it in `agents.mcp`
(schema v18) and the API/CLI/web expose server names. Core resolves
`${secret:NAME}` references from the project's secrets at spawn time into
`RunRequest.mcp` (never logging them; missing secrets fail with
`secret/not-found`). Runner adapters always include the internal `akoso mcp`
server (`issue_new`, `comment`, `block`, `ask`) and cannot have it overridden:
Claude merges agent servers into `<artifactDir>/akoso-mcp.json`
(`mcpServers`, mode 0600) passed through `--mcp-config`, while OpenCode writes
`<artifactDir>/akoso-opencode.json` (`$schema`, local `mcp` entries with a
`command` array, `environment` and `enabled: true`, mode 0600) and sets
`OPENCODE_CONFIG` to that path. Other runners ignore `mcp` for now.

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

`plugins/example` is the built-in reference plugin (statically imported so the
compiled executable includes it) with routes and all three panel placements. It
is off by default and enabled only when listed in `<config>/settings.json`, for
example `{"plugins": ["@akoso/plugin-example"]}`; `akoso init` leaves a project's
`plugins` list empty. Plugin entries in settings and project config accept a
package name/path string or an object `{ use, options }` (normalised on load).
A plugin that fails to load, or whose handler throws, is reported and never
stops the rest.

## The board

Issue status drives the board columns: backlog, todo, in progress, in review,
done, with blocked shown as its own lane. Run states map onto them (building,
checking and fixing are in progress; verifying and passed are in review;
merged is done; needs-human is blocked), so cards move by themselves as agents
work. The dashboard refreshes over the SSE change feed (`/api/changes`), fires
on any database write, including from other processes (`PRAGMA data_version`),
and falls back to polling if the stream drops. `/setup`, `/login`,
`/invite/:token` and `/reset/:token` are served by the same app.

## Control plane

- **Budgets**: monthly caps per agent/project/portfolio from the UTC month's
  cost rows; evaluate once per period, warn at 80% and block at 100%, with
  override approvals and scheduler gating.
- **Approvals**: kinds `plan`, `agent`, `merge`, `budget` in the `approvals`
  table; deciding dispatches the effect, records activity, and wakes the
  requester agent through the heartbeat scan.
- **Execution policy**: `.akoso/config.json` `policy: { "<label>": ["<stage agent>", ...] }`
  runs named agents in order for matching issue labels; `[]` skips verification.
- **Agent controls**: pause/resume/reassign/terminate record activity and kill
  live task/heartbeat pid trees; `agent_sessions` stores resumable sessions per
  project/agent/issue with `limits.session_max_age_min`.
- **Config history**: every project config, agent file and settings write
  records full before/after snapshots and a unified diff in `config_history`;
  rollback validates and restores the snapshot through the normal writer and
  records a new entry.
- **Templates**: versioned JSON of agents (including MCP config with secret
  references), referenced shared skills, routines, policy and budgets; never
  secrets, secret values or routine webhook secrets.

## Telemetry

OpenTelemetry export is opt-in through `telemetry.otlp_endpoint` in global
`settings.json` (empty means disabled; validated http(s) URL without
credentials). `packages/core/src/services/telemetry.ts` is a small OTLP/HTTP
JSON exporter without the SDK: it buffers spans and metrics, flushes in the
background and at the end of run/verify/merge operations, posts to
`<endpoint>/v1/traces` and `/v1/metrics` (5 s timeout), and only logs export
failures. `PipelineContext.telemetry` is threaded through the server, CLI,
supervisor and scheduler. Pipeline spans are `akoso.run`, `akoso.verify`,
`akoso.merge` with child `akoso.session`, `akoso.check` and `akoso.integration`
spans; usage emits `akoso.tokens.input`, `akoso.tokens.output`,
`akoso.tokens.cache` and `akoso.cost.usd` metrics. Export attributes are
metadata only (project, task, run id, role, agent, runner, model, state,
counters), never prompts, output text or secret values; status messages are
masked and the client can mask attribute strings too. Source layout:
`types/telemetry.ts` holds the contracts and `services/telemetry.ts` the
closure-based factory (`newTelemetry`, `telemetryFromSettings`).

## Builds and release (1.0.0)

`bun run build` first builds the dashboard (`apps/web/dist`), copies it to
`dist/web`, then compiles `apps/cli/src/main.ts` to `dist/akoso` with
`--asset dist/web`. The compiled executable embeds the dashboard and serves it
when no `web/` folder sits beside the executable (`findWebDir` checks
`AKOSO_WEB`, `web/` next to the binary, the embedded `web/` asset, then the repo
fallback in source). It works outside the repo with no Bun or Node installed.

`.github/workflows/release.yml` runs on tags `v*`: it checks the tag matches
`package.json` version, builds the web assets, cross-compiles the five Bun
targets (`bun-linux-x64`, `bun-linux-arm64`, `bun-darwin-x64`,
`bun-darwin-arm64`, `bun-windows-x64`) with the embedded `dist/web` asset into
the asset names expected by the install scripts (`akoso-linux-x64`,
`akoso-linux-arm64`, `akoso-darwin-x64`, `akoso-darwin-arm64`,
`akoso-windows-x64.exe`), smoke-tests the native Linux binary, uploads
artifacts and creates the GitHub release with `SHA256SUMS.txt`. The install
scripts download the matching asset and run `akoso install`. On a clean
machine `bun run check` in CI covers Linux, macOS and Windows
(`.github/workflows/ci.yml`).
