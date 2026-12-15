# Working on Akoso

Read this before changing code. CLAUDE.md points here.

## Stack and commands

- Bun workspaces monorepo, TypeScript (strict), no build step between packages:
  each package exports `./src/index.ts`.
- `bun run check` must pass before every commit: Biome lint/format, `tsc`, `bun test`.
- Tests live next to each package in `tests/*.test.ts` and use `bun:test`.
- Use `AKOSO_DB` with a temp path in tests; never touch the real database.

## Style

- Biome: 4 spaces, single quotes, semicolons, 120 columns. Run `bun run lint:fix`.
- Prefer small modules with a doc comment at the top saying what they own.
- Plain error messages that say what happened and what to do.

## Rules for the architecture

- Dependencies point inward: `apps` → `core` → `db`/`shared`; adapters and
  plugins depend only on `adapter-sdk`/`plugin-sdk` (and `shared`), never on `core`.
- Core never names a specific agent CLI or task source. Built-in adapters are
  registered through `Registry` exactly like third-party ones.
- Schema changes are new migrations in `packages/db/src/migrations.ts`. Never
  edit a shipped migration.
- Big output (logs, diffs, transcripts) goes to files in the run's artifact
  folder; the database stores the path.
- Runs on Linux, macOS and Windows. Use `node:path`, never hard-coded `/`.
- Keep the compiled single executable working (`bun run build`): no native
  addons, no runtime-only file reads outside the user's data folders.

## Porting from aroom

The Python original is at https://github.com/AbdRaqeeb/aroom. docs/PORTING.md
maps each Python module to its new home and lists behaviour that must survive
(Windows fixes, recovery after reboot, merge-conflict handling).

## Code style: no classes

No `class` in backend code (everything except `apps/web`), errors included. Follow the
layout of https://github.com/AbdRaqeeb/base-api-hono: factory functions
(`newIssueRepository({ DB })`, `newIssueService(repo)`,
`issuesHttpService(server).registerIssueRoutes(router)`) that return plain objects,
interfaces in `types/`, and `{ message, data }` responses. Errors are made with
`appError(code, message)`. The details are under "Architecture" in `docs/TASKS.md`.

## Logging

Never use `console.*` in backend code. Use the structured logger from
`packages/shared/src/log.ts` (pino, JSON lines, with context such as
`{ project, task, runId }`). CLI output meant for the person goes through
`apps/cli/src/output.ts`. The details are in task T8b of `docs/TASKS.md`.

## Access

Every API route that names a project checks access through the access service
(`can`/`assertCan`), and every list is filtered to the projects the user can see. A
project the user cannot see returns 404. Details are in task T9b of `docs/TASKS.md`.
