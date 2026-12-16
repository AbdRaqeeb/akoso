---
title: Configuration
sidebar_position: 3
---

## Where things live

| | Linux / macOS | Windows |
| --- | --- | --- |
| Config | `~/.config/akoso/`: `settings.json`, `secret.key`, `ui-token`, `skills/`, `templates/` | `%LOCALAPPDATA%\akoso` |
| Data | `~/.local/share/akoso/`: `akoso.db`, `worktrees/`, `runs/`, `chat/`, `previews/`, `backups/` | same folder |
| State | `~/.local/state/akoso/`: logs, pid locks, `setup-code` | same folder |
| Per repo | `.akoso/config.json`, `.akoso/agents/*.md`, `.akoso/skills/`, `.akoso/env.sh` | same |

`XDG_CONFIG_HOME`, `XDG_DATA_HOME` and `XDG_STATE_HOME` move them on any system.

## Environment variables

| Variable | Does |
| --- | --- |
| `AKOSO_DB` | Use a different database file. |
| `AKOSO_WEB` | Serve the dashboard from this folder instead of the built-in copy. |
| `AKOSO_LOG_LEVEL` | `debug`, `info` (default), `warn`, `error`. |
| `AKOSO_TOKEN` | The shared token (before setup only). |
| `AKOSO_REPO`, `AKOSO_REF` | Which GitHub repo and release the install scripts download. |
| `VITE_AKOSO_DOCS_URL` | Build time only (`bun run build:web`): where the dashboard's **Help** links go, for example a hosted copy of these docs. Without it they open the published docs at https://abdraqeeb.github.io/akoso/. |

## settings.json (the whole install)

```json
{
  "ui": { "host": "127.0.0.1", "port": 4500 },
  "server": { "base_url": "http://127.0.0.1:4500", "trusted_origins": [] },
  "auth": { "local_bypass": true },
  "defaults": { "fix_rounds": 2, "auto_merge": false },
  "retention": { "runs_days": 30, "keep_last_per_task": 3 },
  "telemetry": { "otlp_endpoint": "" },
  "plugins": []
}
```

- **server.base_url**: the address people use; links in invites and resets are built from it.
- **server.trusted_origins**: other origins allowed to call the API with cookies.
- **auth.local_bypass**: trust requests from this machine as the admin.
- **telemetry.otlp_endpoint**: send OpenTelemetry traces and metrics (metadata only, no code or prompts) to an OTLP/HTTP endpoint. Empty means off.
- **plugins**: plugins loaded by `akoso ui` for the whole install. Each entry is either a package/path string or an object with `use` and optional `options`, for example `"plugins": ["@akoso/plugin-example"]` or `"plugins": [{ "use": "@akoso/plugin-example", "options": {} }]`. Empty by default: the bundled example plugin is opt-in, a fresh install does not enable it, and `akoso init` writes `"plugins": []` for a project. Restart `akoso ui` after changing the list.

## .akoso/config.json (one project)

Read and change single keys with `akoso config <project> [key] [value]`, the dashboard, or by editing the file. Every change is kept in config history.

| Key | Default | Meaning |
| --- | --- | --- |
| `base_branch` | `main` | Branch to merge into. |
| `tasks.source` | `markdown` | `markdown`, `native`, `files` or `github`. |
| `tasks.file` | `docs/PLAN.md` | Plan file for the markdown source. |
| `tasks.id_regex` | detected | What a task key looks like. |
| `commands.setup` | detected | Run in each new worktree. |
| `commands.checks` | detected | Must pass before verify. |
| `commands.pre_merge` | typecheck | Run again after merging the latest base. |
| `commands.e2e`, `e2e_on` | | End-to-end command, and folders whose changes trigger it. |
| `commands.setup_timeout_min`, `check_timeout_min` | 25 | Timeouts. |
| `isolation.env_script` | `.akoso/env.sh` | Sourced before setup and checks in each worktree. |
| `isolation.copy_env` | `[]` | Files (e.g. `.env`) copied into each worktree. |
| `agents.<role>.runner/model/timeout_min` | | See [Agents](../guide/agents.md). |
| `limits.fix_rounds` | 2 | Fix attempts after a failed check or verify. |
| `limits.run_budget_usd` | 20 | Stop a single run above this cost. |
| `limits.auto_merge` | false | Merge passed runs without asking. |
| `limits.autopilot` | false | Let the supervisor schedule this project. |
| `limits.builders`, `limits.verifiers` | 1, 2 | How many run at once. |
| `limits.requeue_attempts` | 2 | Automatic retries before *blocked*. |
| `limits.session_max_age_min` | 1440 | Resume an agent's session if it's younger than this. |
| `fallbacks` | `[]` | Models to rotate to on quota errors. |
| `research.auto`, `required`, `triggers`, `dir` | | When to research before building. |
| `paths.allow`, `paths.deny` | `[]` | Tell the agent which files it may and may not change (instructions in the brief, not enforced). |
| `push.enabled`, `remote`, `branch` | off | Push after merge. |
| `preview.command`, `port`, `url`, `cwd` | detected | The Preview panel. |
| `policy` | `{}` | Label → verifier stages. See [Execution policy](../guide/tasks-and-runs.md#execution-policy). |
| `plugins` | `[]` | Plugin names/paths or `{ use, options }` entries for this project (off by default). |

`limits.max_tasks` and `limits.async` are accepted for compatibility with aroom configs and are not used.
