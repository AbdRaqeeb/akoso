<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/akoso-logo-dark.png">
    <img src="assets/brand/akoso-logo.png" alt="Akoso" width="360">
  </picture>
</p>

# Akoso

*Akoso* (from Yoruba: management, control) runs teams of coding agents
across many git repositories. Agents take tasks from a board, research, build in
their own git worktree, get checked by a verifier, and merge. You watch the
board move and step in only when something needs you.

It is the TypeScript successor to [aroom](https://github.com/AbdRaqeeb/aroom);
**Release 1.0** (`akoso 1.0.0`) has the full port and control plane. See
[docs/CUTOVER.md](docs/CUTOVER.md) for the cutover checklist and
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the pieces fit.

## Install

Release builds are single executables for Linux x64/arm64, macOS x64/arm64 and
Windows x64. They need git and bash (Git Bash on Windows), plus whichever agent
CLIs you use; Node and Bun are not needed at runtime. Each executable embeds
the dashboard, so no extra folder is required.

Linux and macOS:

```bash
curl -fsSL https://raw.githubusercontent.com/AbdRaqeeb/akoso/main/scripts/install.sh | bash -s -- --service
```

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/AbdRaqeeb/akoso/main/scripts/install.ps1 | iex
# with the background services:
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/AbdRaqeeb/akoso/main/scripts/install.ps1))) -Service
```

The scripts download the matching release executable from GitHub
(`akoso-linux-x64`, `akoso-linux-arm64`, `akoso-darwin-x64`,
`akoso-darwin-arm64`, `akoso-windows-x64.exe`) and run `akoso install`.
`--service` / `-Service` also installs the background services (`akoso ui` and
`akoso supervise`): systemd user units on Linux, launchd agents on macOS and
Task Scheduler entries on Windows. Use `--listen ADDR` / `-Listen ADDR` to
change the dashboard bind address (default `127.0.0.1`).

Then open the dashboard:

```bash
akoso ui                 # http://127.0.0.1:4500 (first run: finish /setup)
akoso supervise          # run autopilot in the foreground (or use the service)
akoso doctor             # database, git, bash, runners, projects
```

Releases are built from tags `v*` (for example `v1.0.0`) by
`.github/workflows/release.yml`; a tag must match the version in
`package.json`.

## Develop

Needs [Bun](https://bun.sh) 1.4 or newer and git.

```bash
bun install
bun run check            # biome lint + tsc + bun test
bun run dev doctor       # run the CLI from source
bun run build            # web build + single executable dist/akoso (dashboard embedded) + dist/web
bun run dev ui           # dashboard and board on http://127.0.0.1:4500
bun run dev:web          # dashboard with hot reload (proxies /api to :4500)
```

Quick start in a repo:

```bash
cd my-project
akoso init               # detect commands, write .akoso/config.json, register
akoso sync               # import tasks from docs/PLAN.md / files / GitHub
akoso run --mock         # build, check, verify and merge with the mock runner
akoso start my-project   # turn autopilot on (then run `akoso supervise`)
akoso ui                 # board, inbox, projects and settings in the browser
```

`AKOSO_DB=/tmp/test.db` points everything at a throwaway database. `akoso help`
lists every command and option. To open the dashboard from a phone, listen on
all interfaces (`akoso ui --host 0.0.0.0`): sign in with the first-run setup or
a one-time setup code, then invite people or create API keys in Settings.

## Features

- **Board and dashboard** (`apps/web`): drag-and-drop Kanban board (backlog,
  todo, in progress, in review, done, blocked) with card sheets, comment
  threads, run events/artifacts, live updates over SSE, overview, inbox with
  plain-language diagnosis and one-click fixes, activity, git, preview,
  project chat, conflict resolver, mobile navigation and Cmd/Ctrl-K search
  (SQLite FTS5) across issues, runs, comments and agents.
- **Run pipeline** (`packages/core`): brief → research → build → checks →
  verify → fix loop → pre-merge integration gate → squash merge → push. Each
  run has its own worktree and `akoso/<task>` branch, per-task locks,
  crash/reboot recovery, stall detection, model rotation on quota/rate-limit/
  model errors and a serialized per-project merge queue.
- **Agents**: Claude Code, OpenCode, Codex, Gemini CLI, Cursor agent, a
  process runner, an HTTP/SSE runner and the mock runner. Direct runs with
  `akoso agent <runner> "prompt"`, `akoso agent issue|comment|block|ask` tools
  inside runs, and an MCP stdio server (`akoso mcp`) exposing the same tools.
- **Named agents**: `.akoso/agents/<name>.md` defines roles (`builder`,
  `verifier`, `researcher`, `lead` and custom reviewers), runner, model,
  instructions, skills, manager, heartbeat schedule/wake triggers and
  per-agent MCP servers with `${secret:NAME}` references. Agent controls
  pause, resume, reassign and terminate; agent sessions resume across
  heartbeats, replies and fix rounds.
- **Goals, planning and autonomy**: mission → goal → issue links in every
  brief; the lead agent drafts plans into approval-gated backlog issues;
  schedules and webhook triggers (`akoso routine`, HMAC-signed
  `POST /hooks/routines/:id`) create issues; heartbeats wake agents on
  schedule and on assignment, comments or approvals.
- **Control**: monthly USD budgets for agents, projects and portfolios
  (warn at 80%, block at 100%, approved overrides), approvals for plans, new
  agents, merges and budget overrides, per-label execution policy stages,
  config history with diffs and rollback, cost views, retention pruning and
  `backup`/`restore` archives.
- **Multi-user access**: first-run `/setup`, email/password accounts via
  better-auth, one-time invites and password resets, API keys, workspaces,
  per-project roles (`owner`, `member`, `viewer`), instance admins, loopback
  local bypass and the legacy shared token before setup. Hidden projects
  return 404 everywhere.
- **Team portability**: shared and per-repo `SKILL.md` libraries synced into
  runner skill folders for each run, encrypted per-project secrets (AES-GCM,
  injected at spawn and masked in logs/events, never exported), and versioned
  team templates (`akoso template export|import`, global library) that omit
  secrets.
- **Organization**: portfolios grouping projects under one mission, budget
  and cross-project board/org chart, an org chart from agent managers, and a
  templates library.
- **Extensibility**: adapter SDK (runners and task sources) and plugin API v2
  (`definePlugin`, event subscriptions, HTTP routes mounted under
  `/api/plugins/<id>/`, and dashboard panels rendered as sandboxed iframes;
  `plugins/example` is the built-in reference plugin, off by default and
  enabled by listing `"@akoso/plugin-example"` under `plugins` in
  `<config>/settings.json`).
- **Telemetry**: opt-in OpenTelemetry export set by
  `telemetry.otlp_endpoint` in `<config>/settings.json` (OTLP/HTTP JSON spans
  and metrics, metadata only, disabled when empty).

## Commands

```text
Projects   init, add, track, remove, rename, projects, config, sync, import aroom
Work       issue, comment, goal, plan, routine, portfolio, run, verify, merge, clean, runs
Agents     agent, mcp, agents, skills, secret, template
Autopilot  start, pause, supervise, approvals, approve, reject, revise, costs, budget
Access     ui, token, user, access, key
System     prune, backup, restore, adapters, doctor, install, uninstall, --version
```

See `akoso help` for usage, or [docs/PORTING.md](docs/PORTING.md) for the
detailed behaviour and differences from aroom.

## Data and configuration

- Linux/macOS (XDG): config `~/.config/akoso` (`settings.json`, `secret.key`,
  `ui-token`, `skills/`, `templates/`), data `~/.local/share/akoso`
  (`akoso.db`, `worktrees/`, `runs/`, `chat/`, `previews/`, `backups/`) and
  state `~/.local/state/akoso` (logs, pid locks, `setup-code`). Windows defaults
  to `%LOCALAPPDATA%\akoso` for all three; setting the `XDG_*` variables
  overrides that on any platform.
- Per repo: `.akoso/config.json` (commands, limits, fallbacks, push, preview,
  policy, plugins; legacy `.agent/config.json` is read as a fallback),
  `.akoso/agents/*.md`, `.akoso/skills/`.
- Environment overrides: `AKOSO_DB`, `AKOSO_TOKEN`, `AKOSO_WEB`,
  `AKOSO_LOG_LEVEL`, `AKOSO_REPO`/`AKOSO_REF` for the install scripts.
- Large output stays on disk under the run artifact folder; the database keeps
  metadata and paths.

## Layout

```text
apps/
  cli/                 the akoso command (compiled into one executable)
  server/              HTTP API, SSE change feed, auth middleware, plugin mounting
  web/                 React dashboard (board, inbox, projects, settings, …)
  mcp/                 MCP stdio server for agent tools
packages/
  shared/              paths, time, process helpers, errors, logger, cron
  db/                  SQLite store and numbered migrations (schema v18)
  core/                registry, services, pipelines, scheduler, search, telemetry
  config/              project/settings config, agents/teams, config history
  auth/                better-auth users, workspaces, roles, API keys, setup codes
  git/                 worktrees, squash merge, conflict reset, fast-forward push
  adapter-sdk/         runner and task-source interfaces
  plugin-sdk/          plugin API v2: events, routes, panels
adapters/
  runners/             claude, opencode, codex, gemini, cursor, process, http, mock
  sources/             markdown (docs/PLAN.md), files, github
plugins/example/       reference plugin, opt-in via settings plugins (routes + panels)
scripts/               install.sh, install.ps1, copy-web.ts
docs/                  architecture, porting map, cutover, roadmap, cloud notes
```

## Docs

The user guide, a page-by-page tour of the dashboard, the runbook and the CLI
reference are a Docusaurus site in `apps/docs`:

```bash
bun run docs          # http://localhost:4700
bun run docs:build    # static site in apps/docs/build
```

Screenshots come from a throwaway demo install, never your own data:
`apps/docs/scripts/seed-demo.sh <dir>`, start `akoso ui --port 4600` with its
`env.sh`, then `bun apps/docs/scripts/screenshots.ts`.

Design notes:

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — layers, services, storage,
  auth, plugins, MCP, telemetry and release builds.
- [docs/PORTING.md](docs/PORTING.md) — aroom module map, behaviour that must
  survive and deliberate differences.
- [docs/CUTOVER.md](docs/CUTOVER.md) — switching from aroom to Akoso and the
  remaining manual verification checklist.
- [docs/ROADMAP.md](docs/ROADMAP.md) — the 1.0 scope and phases.
- [docs/CLOUD.md](docs/CLOUD.md) — notes on a future hosted version.
