# Alákòóso

*Alákòóso* (Yoruba: coordinator, administrator) runs teams of coding agents
across many git repos. Agents get tasks from a board, research, build in their
own git worktree, get checked by a verifier, and merge. You watch the board
move and step in only when something needs you.

It is the TypeScript successor to [aroom](https://github.com/AbdRaqeeb/aroom).
**Status: early.** The foundations (database, adapter and plugin SDKs) are in;
the aroom pipeline is being ported. See [docs/ROADMAP.md](docs/ROADMAP.md).

## Develop

Needs [Bun](https://bun.sh) 1.3 or newer and git.

```bash
bun install
bun run check            # biome lint + tsc + bun test
bun run dev doctor       # run the CLI from source
bun run build            # single executable: dist/alakoso
```

`ALAKOSO_DB=/tmp/test.db` points everything at a throwaway database.

## Layout

```
apps/
  cli/                 the alakoso command (compiled into one executable)
  server/              HTTP API + dashboard host            (coming)
  web/                 React dashboard: board, inbox, runs  (coming)
packages/
  shared/              paths, time, JSON helpers
  db/                  SQLite store and migrations
  adapter-sdk/         interfaces for runners and task sources
  plugin-sdk/          interface for plugins and events
  core/                registry, event bus, and (coming) issues, pipeline, scheduler
adapters/
  runners/mock/        fake agent for tests and dry runs
  runners/claude/      Claude Code                           (coming)
  runners/opencode/    OpenCode                              (coming)
  sources/markdown/    tasks from docs/PLAN.md               (coming)
  sources/github/      tasks from GitHub issues              (coming)
plugins/               first-party plugins
docs/                  architecture, porting map, roadmap
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the pieces fit and
how to write an adapter or a plugin.
