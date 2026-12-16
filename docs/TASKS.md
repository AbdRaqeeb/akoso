# Tasks for the next agent

Work through these in order, T1 to T40; T40 is the last task. Each one is small enough for one session.
Read `AGENTS.md`, `docs/ROADMAP.md`, `docs/PORTING.md` and `docs/ARCHITECTURE.md`
first. The Python original is in `~/dev/apps/aroom/agentroom/` (read it; never edit it).

Rules for every task:

- Branch `p0.X-name` from `main`, commit with a clear message, run `bun run check`
  (Biome + tsc + bun test) until it is clean, then fast-forward `main` and push.
- Never run a real agent CLI (`claude`, `opencode`) in tests: use the mock runner
  (`adapters/runners/mock`) or a fake CLI script (see `packages/core/tests/runner-host.test.ts`).
- Tests use temp dirs and set `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `LOCALAPPDATA` and
  `AKOSO_DB` so they never touch real data (see `packages/core/tests/pipeline.test.ts`).
- Tick the roadmap item when done, and note behaviour changes in `docs/PORTING.md`.
- **No classes in backend code** (everything except `apps/web`). Follow the layout of
  https://github.com/AbdRaqeeb/base-api-hono (described under "Architecture" below):
  factory functions that return plain objects, interfaces in `types/`, and errors made with
  `appError(code, message)`. Tasks T8 and T9 convert the existing code. Every task after
  that must follow it.
- When a task is done, add `— DONE` to its heading in this file.

## State when this was written

- T1–T46 and T7b are done and on `main`: all roadmap phases complete, version 1.0.0,
  release workflow and docs updated; Phase 7 fixes (T41–T46: Overview/Needs you counts,
  agent questions, running vs ready-to-merge, sidebar layout, readable run search,
  opt-in example plugin) are complete.
- Remaining manual cutover steps (tracked in `docs/CUTOVER.md`): confirm CI green on all
  three OSes, tag `v1.0.0` to publish release assets, clean-machine installs with
  `install.sh`/`install.ps1`, one real project run with autopilot, then retire aroom in
  its own README.

---

## Architecture (applies to every task)

The model is https://github.com/AbdRaqeeb/base-api-hono. Clone it and read `src/app.ts`,
`src/api/username.ts`, `src/repositories/user.ts`, `src/services/user.ts`,
`src/types/server.ts` and `tests/utils/server.ts` before T8.

- **No `class`** anywhere outside `apps/web`, including errors. Instead of `new Thing(db)` use
  `newThingRepository({ DB })` or `newThingService(deps)`: a function that keeps its
  state in a closure and returns `{ create, get, list, update, remove, ... }`. Inner
  helpers are plain functions in the same file. Its type is an interface in `types/`
  (`ThingRepository`, `ThingService`).
- **Layers, in each package that has data:**
  - `repositories/<name>.ts`: SQL only, one per table group (issues, runs, costs,
    comments, activity, approvals, …). It takes `{ DB }` (the bun:sqlite `Database`). No
    business rules.
  - `services/<name>.ts`: rules and workflows. Takes repositories and other services.
  - `types/<name>.ts`: entities, `Create`/`Update`/`Filter` shapes, and
    `Repository`/`Service` interfaces. `types/index.ts` re-exports them all.
  - `repositories/index.ts` has `createRepositories(DB): Repository` and
    `services/index.ts` has `createServices(repo, deps): Services`. Each `index.ts`
    barrel-exports its folder.
- **apps/server** follows base-api-hono's shape:
  - `src/app.ts`: `createApplication(opts)` builds `app` and `router` (Hono) and a
    `Server` object `{ app, repo, services, feed, bus, config }`. It mounts every route
    module with `api.<name>HttpService(server).register<Name>Routes(router)` and does
    `app.route('/api', router)`.
  - `src/api/<name>.ts`, one per resource: projects, issues, runs, activity, git,
    settings, changes (SSE), auth, and later conflicts, preview, chat, sessions, goals,
    approvals, … Each exports `<name>HttpService(server)`, which returns
    `{ register<Name>Routes }`. Handlers are inner functions that wrap their body in
    `try { … } catch (error) { return serverErrorResponse(context, '[IssueHttpService][Create]', error) }`.
  - `src/api/middlewares/`: auth (the token and cookie logic now in `auth.ts`) and
    same-origin.
  - `src/lib/response.ts`: `successResponse(context, status, message, data?)`,
    `errorResponse(context, status, message, error?, data?)` and
    `serverErrorResponse(context, source, error)`. The JSON body is always
    `{ message, data }`, so the web client reads `.data`.
  - `src/lib/validations/`: request validation, one file per resource (use `zod`).
  - `src/types/`: `Server`, `Env`, `Router`, `App` and `HttpStatusCode` (an enum in `types/enums`).
  - `src/project.ts`: name, cookie name, token file name.
  - The change feed becomes `newChangeFeed(db, intervalMs)`, which returns
    `{ check, subscribe, start, stop, version }`.
- **Errors:** add `packages/shared/src/errors.ts` with
  `appError(code: string, message: string, extra?)`, which returns an `Error` with
  `code` set, and `isAppError(error, code?)`. Codes replace the error classes:
  `issue/not-found`, `issue/conflict`, `pipeline/failed` (with `kind`),
  `config/invalid`, `git/failed`, `db/schema-too-new`, `shell/missing-bash`, `cli/usage`.
  The server maps codes to HTTP status in one place (`lib/response.ts`): `*/not-found` →
  404, `*/conflict` and `*/invalid` → 409/400, anything else → 500.
- **Logging:** never `console.*` in backend code. Use the logger from
  `packages/shared/src/log.ts` (task T8b). Logs are structured (pino, JSON lines) with
  context fields, e.g. `logger.info({ project, task, runId }, 'run started')` and
  `logger.error({ err }, '[Scheduler][Tick] failed')`. Two kinds of output are
  different things:
  - **Logs** (what a service did, errors, timings) go to the logger.
  - **CLI output for the person** (tables, `--json` results, prompts) is not logging.
    It goes through `apps/cli/src/output.ts` (`print`, `printJson`, `printError`), which
    writes to stdout/stderr. That is the only place allowed to touch `process.stdout`.
- **Tests:**
  - `apps/server/tests/{unit,integration,e2e}` and `tests/utils/{server,data,context}.ts`,
    as in base-api-hono. `utils/server.ts` builds a test app over a temp database and
    returns `{ get, post, patch, put, delete }`.
  - Packages keep `tests/` and mirror the same split once they have more than a few files.

---

## T1. Finish the resume changes (P0.12, part 1) — DONE

1. Apply the verifier `kind` change above.
2. Tests in `packages/core/tests/pipeline.test.ts`:
   - resume reuses the run: same `run.id`, `artifactDir` and events file, `resume_count` goes up
   - `continueRound: true` keeps `data.round` and passes `data.issues` into the builder's
     fix round (check the builder's prompt: the mock writes the prompt into
     `akoso-mock/<task>.md`)
   - a builder failure with `error.kind = 'quota'` stores `error_kind: 'quota'`, and
     `isTransient(run)` is true; a plain failure is not transient
3. Fix whatever the existing tests now catch.

Accept: `bun run check` clean.

## T2. `verifyTask` (P0.12, part 2) — DONE

Port `verify_task_phase` from `aroom/agentroom/pipeline.py` (around line 1396) to
`packages/core/src/pipeline/task.ts` as
`verifyTask(ctx, key, { overrides? }): Promise<Run>`. It verifies a run whose state
is `built`, using the same run row.

- Refuses (`PipelineError`) when there is no run, the run is not `built`, or there is no
  worktree or branch. Returns the run unchanged if it is already `passed`.
- Takes the issue lock (`issues.checkout(project, key, lockOwner('run:' + key))`) and
  releases it in `finally`.
- State `verifying`, step `verifier round N`. Write `diff.patch`, remove the old verify.md, run
  the verifier session (reuse `session()`), commit verifier changes, `parseVerify`.
- PASS plus verifier commits: re-run the checks (`runChecks`). A failure becomes FAIL with
  "The verifier's added tests failed".
- PASS: run `integrationGate`. A failure becomes FAIL with its detail.
- PASS → `passed`, `ready to merge`, finished. FAIL → `fixing` (step `fix round N`,
  `data.issues`) while `round <= fix_rounds`, else `needs-human`, plus a comment via `c.say`.
  Integration conflicts get one extra round (`data.integration_failures`).
- An agent error with no verify.md → `failed`, with `data.error` and `data.error_kind`.

Tests: `runTask(..., { stopAfterChecks: true })` gives `built`, then `verifyTask`
gives `passed` and the card is in In review. With `AKOSO_MOCK_FAIL_FIRST=1` it gives
`fixing`, and the issue text mentions the mock blocker.

## T3. The scheduler (P0.12, part 3) — DONE

New file `packages/core/src/scheduler.ts`, exported from `packages/core/src/index.ts`.
It is a port of `aroom/agentroom/async_loop.py`, but runs **in process**: each lane is a
promise with its own `AbortController`. Agents are already separate process trees, and git
calls are synchronous, so lanes cannot interleave git commands.

```ts
new Scheduler(load: () => PipelineContext, opts: { intervalMs?, once?, stallMs? /* 20 min */, now? })
scheduler.tick(): Promise<boolean>   // did anything happen
scheduler.run(): Promise<void>       // loop until stop() (or idle, when once)
scheduler.stop(): void               // abort every lane
```

Config:

- Add `limits.autopilot: boolean` (default `false`) to `packages/config/src/types.ts`
  and `defaults.ts`. Only projects with autopilot on are scheduled. This matters because
  aroom still runs the same repos.
- Add top-level `fallbacks: { runner: string; model: string }[]` (default `[]`): models
  to rotate to, in order.

Each tick, in this order (use the latest run per task: `Runs.list({ project, task, limit: 1 })`):

1. **Recover**: a run in an active state (`ACTIVE_STATES`, except `fixing`/`queued`) with no
   lane, whose `data.pid` is dead (`pidAlive`) or is this process:
   - `merging`: if `<runsRoot>/merge.lock` exists, run `git reset --hard HEAD` in the main
     checkout, delete the lock, then set state `passed`
   - `verifying` → `built`
   - otherwise, if the worktree exists → `fixing`, with issues "interrupted by a restart…";
     with no worktree → `failed`
2. **Stalls**: a lane whose run folder (`newestMtime` from `@akoso/shared`) and start time
   are both older than `stallMs`: mark the lane stalled and abort it. Treat the result as
   a failure: "no activity for 20 minutes".
3. **Finished lanes**: a failed build or verify is either transient (`isTransient`) or not.
   - Transient → rotate: `data.rotation` is an index into `fallbacks`. Store the next
     model as `data.overrides` for all three roles. When the list is exhausted, clear the
     rotation and set `data.retry_after = now + 15 min`. Build failures go to state
     `fixing`; verify failures go to `built`.
   - Not transient → retry once (`data.build_failures` / `data.verify_failures`), then
     `needs-human`.
4. **Auto requeue**: a run in `needs-human` or `failed`, with `requeue_count <
   limits.requeue_attempts`, `retry_after` passed, and a worktree that exists → state
   `fixing`, with a note, `requeue_count + 1` and `priority + 1`. Otherwise set
   `data.gave_up = true` and leave the issue blocked.
5. **Merge** (when `limits.auto_merge`): one `passed` run at a time, using
   `mergeTask(ctx, key, { autoFix: true })`.
6. **Verifiers**: up to `limits.verifiers` lanes. Candidates are `built` runs where
   `retry_after` has passed, ordered by oldest `updatedAt`. Each lane runs
   `verifyTask(ctx, key, { overrides: run.data.overrides })`.
7. **Builders**: up to `limits.builders` lanes.
   - First, `fixing` runs (priority desc, then oldest), via `runTask(ctx, key, { resume: true,
     continueRound: true, stopAfterChecks: true, overrides })`.
   - Then `issues.ready(project)`, via `runTask(ctx, key, { stopAfterChecks: true })`. Use
     `fresh: true` if the last run was merged or stopped.
   - An issue a person dragged back to To do whose last run is needs-human or failed, with
     its worktree: resume it with the note "A person moved this back to To do".
   - Skip issues locked by another live owner.
8. **Push**: if `push.enabled`, call `pushFastForward` at most every 2 minutes (it never
   forces).

Tests (`packages/core/tests/scheduler.test.ts`, mock runner, `intervalMs` small):

- `once` with autopilot and auto_merge on a 3-task plan: all three merge, the issues are done,
  and the plan is ticked
- builders: 2 never run more than 2 lanes at once
- recovery: hand-make a `building` run with a dead pid (e.g. 999999) and a worktree, then one
  `merging` run with `merge.lock` and a dirty main checkout. One tick → `fixing` and
  `passed`, and main is clean. Running on to the end merges both. **This is the P0.12
  acceptance.**
- rotation: a fake runner that fails with `kind: 'quota'` and `fallbacks: [{runner:'mock'}]`
  → it retries on mock and passes. With no fallbacks → `retry_after` is about 15 minutes away.
- stall: `stallMs: 200` and a fake runner that sleeps → the lane is aborted and the run
  becomes `fixing` (first failure)

## T4. Supervisor and CLI (P0.12, part 4) — DONE

- `packages/core/src/supervisor.ts`: `Supervisor` runs one `Scheduler` per registered managed
  project with `limits.autopilot`. It rereads the project list every minute, starts or stops
  schedulers as autopilot changes, catches and logs tick errors (one project never stops the
  others), and restarts a scheduler that has not ticked for 10 minutes.
- CLI (`apps/cli/src/commands/`):
  - `akoso start <project>` sets `limits.autopilot = true` (use `setConfigKey` from
    `@akoso/config`, then commit the config)
  - `akoso pause <project>` sets it to false
  - `akoso supervise [--once]` runs the supervisor in the foreground, with
    `setProcessTitle('supervisor')`
  - `akoso verify <task>` runs `verifyTask`
- Tick P0.12 in `docs/ROADMAP.md`.

## T5. Dashboard parity: runs (P0.13, part 1) — DONE

API in `apps/server/src/app.ts`, with tests in `apps/server/tests/api.test.ts`:

- `GET /api/runs?project=&task=`
- `GET /api/runs/:id`
- `GET /api/runs/:id/events?after=N` (`readEvents`)
- `GET /api/runs/:id/files/:name` for brief.md, verify.md, diff.patch and notes.md only (no
  path escapes)
- `POST /api/projects/:p/issues/:key/run` `{ action: 'run'|'resume'|'verify'|'merge'|'clean', note? }`
  starts the action in the background and returns 202

Web (`apps/web`):

- The card sheet shows the latest run: state, the pipeline bar (port `PipelineBar` from
  `aroom/web/src/components/ui.tsx`), live events, and verify.md rendered as markdown
- Buttons: Run, Resume with note, Merge, Clean
- Cards show the live run step under the title

Check it at 390px and on desktop.

## T6. Dashboard parity: the rest (P0.13, part 2) — DONE

Port the remaining aroom pages from `aroom/web/src/routes`: overview, inbox ("needs you":
blocked issues and failed runs, with the reason and buttons to fix them), activity, git,
and settings (models per role, autopilot toggle, fallbacks).

Add a bottom tab bar on phones. When you do, restore the 84px bottom padding in `board.tsx`
and `toast.tsx`.

## T7. Install and services (P0.14) — DONE

Port `aroom` install and service files:

- systemd user units on Linux, launchd on macOS, Task Scheduler on Windows
- for `akoso ui` and `akoso supervise`
- `akoso install` and `akoso uninstall`
- The release build is `bun run build` → `dist/akoso` plus `dist/web`.

Accept: on a fresh machine, the install puts the binary on PATH and both services come back
after a reboot.

## T7b. Windows CI is red (do this first) — DONE

**Update after commit 869aab1:** the main cause was that Bun ignores `[test] timeout` in
`bunfig.toml`. The 60s limit is now passed on the test command (`bun run test`), and the
scheduler tests pass on Windows. Two failures are left, and both are real Windows bugs:

- `runner host > timeout and stop kill the process tree` hangs for the full 60s:
  stopping a run does not kill the agent process tree on Windows, so the stream never
  ends. Look at `killTree` and how `runner-host.ts` waits for exit; on Windows use
  `taskkill /T /F /PID`, and close the stdout/stderr readers after the kill.
- `supervisor > paused projects are not scheduled; autopilot changes start and stop
  them`: the diff shows 11 lines received where 1 was expected. Read the full log.

The original notes follow.


The CI run for commit 98561de passes on Ubuntu and fails on Windows. These tests fail:

- `runner host > timeout and stop kill the process tree` (fails at about 5.0s, so this is
  the test's own wait, not the time limit; the kill of the process tree probably does not
  work on Windows: see `killTree` in `packages/shared/src/process.ts`)
- `scheduler > once with autopilot and auto_merge merges a 3-task plan and ticks it`
  (Expected "merged")
- `scheduler > builders never run more than the configured number of lanes` (Expected 0)
- `scheduler > recovers a dead build and a stale merge after a restart` (Expected "merged")
- `scheduler > a transient failure rotates to the next fallback and passes`
- `supervisor > a tick error on one project does not stop the others`

Get the full log with `gh run view <id> --log-failed`. In each failing test, print the
run's `data.error` and the last events, which will show why the run did not merge
(likely candidates: the lock file under `runsRoot` still being held, `pidAlive` on
Windows, or path separators in git commands). Fix the code, not the assertions, then
push and watch CI until Windows is green. macOS jobs are sometimes cancelled for lack of
runners; that is not a failure.

## T8. Server architecture (no behaviour change) — DONE

Restructure `apps/server` to the layout under "Architecture":

- `api/` route modules, `api/middlewares/`, `lib/response.ts`, `lib/validations/`,
  `types/`, `project.ts`, and `createApplication`
- `ChangeFeed` becomes `newChangeFeed`
- Every response is `{ message, data }`

Update `apps/web/src/lib/api.ts` to read `.data`, and check that every page still loads.
Move the server tests into `tests/{unit,integration,e2e}` with `tests/utils/server.ts`.

Accept:
- `bun run check` is clean
- `grep -rn "class " apps/server/src` finds nothing
- The board, a card sheet, the inbox and settings work in the browser (`bun run build && dist/akoso ui`)

## T8b. Structured logging — DONE

Follow `src/log/index.ts` in base-api-hono, adapted for a local tool that ships as a
single compiled binary.

- `packages/shared/src/log.ts`: `createLogger({ name, level?, file? })` and a default `logger`.
  - Use pino with **no worker-thread transports**: `pino.transport` targets are files loaded
    at runtime and break in `bun build --compile`. Use `pino.multistream` with
    `pino.destination` streams instead.
  - Level comes from `AKOSO_LOG_LEVEL` (default `info`).
  - The error serializer is the same as base-api-hono's.
  - `redact` covers `token`, `*.token`, `authorization`, `cookie`, `password` and
    `secret*` (secrets matter from T32 on).
  - Child loggers: `logger.child({ project, task, runId })`.
  - Pretty output (pino-pretty used as a stream, not a transport) only when
    `AKOSO_LOG_PRETTY=1` or stderr is a TTY in `akoso ui` / `supervise` run by hand.
- Where logs go: long-running services (`ui`, `supervise`, the scheduler, and lanes) write
  JSON lines to `<state>/logs/<service>.log` and to stderr. Rotate it at startup when it
  is over 10 MB (keep 3). The service units from T7 already capture stderr.
- Server: `logRequestMiddleware()` (method, path, status, duration and request id; **no
  headers or bodies**, because they carry the session cookie and token), `requestId()`
  from hono, and `serverErrorResponse` logs through the logger, as in base-api-hono.
- Replace every `console.*` outside `apps/web`:
  - In packages, use the logger (for example `packages/core/src/registry.ts`).
  - In `apps/cli`, use `apps/cli/src/output.ts` for what the user asked to see, and the
    logger for diagnostics.
- Add a test that a request log line has no `cookie`/`authorization`, and that a redacted
  field prints `[Redacted]`.
- Add a lint guard: in `biome.json`, enable `suspicious/noConsole` as an error, with an
  override that allows it in `apps/web` and `apps/cli/src/output.ts`.

Accept:
- `bun run check` is clean, including the noConsole rule
- `AKOSO_LOG_LEVEL=debug dist/akoso supervise --once` prints JSON lines with
  project/task fields
- `<state>/logs/supervise.log` exists

## T9. Package architecture (no behaviour change) — DONE

- `packages/shared/src/errors.ts` with `appError`/`isAppError`. Replace every
  `class … extends Error` (IssueError, PipelineError, ConfigError, MissingBashError,
  SchemaTooNewError, GitError, UsageError), and every `instanceof` check on them, with codes.
- `packages/core`:
  - `repositories/` (issue, run, cost, comment, activity) and `services/` (issue,
    run, sync, pipeline, scheduler, supervisor), with `types/`.
  - `Issues` → `newIssueRepository({ DB })` plus `newIssueService(...)`.
  - `Runs` → `newRunRepository({ DB })` plus `newRunService(...)`.
  - `Registry` → `newRegistry()`; `EventBus` → `newEventBus()`.
  - `Scheduler` → `newScheduler(load, opts)` returning `{ tick, run, stop, shutdown }`.
  - `Supervisor` → `newSupervisor(...)`.
  - `RunControl` → `newRunControl(ctx, run)`.
- `packages/adapter-sdk`: `EventChannel` → `newEventChannel<T>()`, which returns
  `{ push, end, fail, [Symbol.asyncIterator] }`. Keep `defineCliRunner`/`defineRunner`/
  `defineSource` and the adapter contract as they are, so adapters keep working.
- Update the CLI, the server and the tests.

Accept:
- `bun run check` is clean
- `grep -rnE "^(export )?(abstract )?class " apps packages adapters --include='*.ts' | grep -v apps/web` prints nothing
- `docs/ARCHITECTURE.md` describes the layers

## T9b. Users, login and per-project access (P0.15, was T36) — DONE

Akoso gets real users. Sign in to the dashboard and see only the projects you have access to.
It starts **local** (one machine, one SQLite file), but is built so a hosted
version can come later without a rewrite (see "Room for the cloud" at the end).

Read `src/lib/better_auth/`, `src/api/auth.ts` and `src/services/email/` in
https://github.com/AbdRaqeeb/base-api-hono first: follow the same shape.

### Auth library

- **better-auth** (pin the version) in `packages/auth` (new package; no classes;
  `newAuth({ db, config, email })` returns the better-auth instance plus helpers).
- **Database:** pass the bun:sqlite `Database` that Akoso already opens.
  - Check that the pinned better-auth version supports bun:sqlite directly. If it
    doesn't, use its Kysely adapter with a bun:sqlite dialect.
  - Same file (`akoso.db`). No second database.
- **Migrations:** better-auth's tables (`user`, `session`, `account`, `verification`,
  plus those of the plugins below) are created by **Akoso's own numbered migration**
  in `packages/db/src/migrations.ts`, not by better-auth's CLI at runtime.
  - Generate the SQL once with `bunx @better-auth/cli generate`, review it, and commit it as
    the next migration.
  - The compiled binary must set up its database without extra steps.
- **Plugins:**
  - `admin`: instance roles `admin` (whoever set up the install) and `user`
  - `organization`: workspaces (see below)
  - `apiKey`: keys for the CLI, scripts and other machines
- **Login:** email and password. Social providers (Google, GitHub) are wired but **off** by
  default, enabled from config when someone hosts it.
- **No email verification locally.**
- **Email sender:** an `EmailService` interface (`send({ to, subject, html, text })`)
  with one implementation, `log`. It writes the message (and any link) to the logger and
  prints it in the CLI. A hosted setup can add Resend/SMTP later, the way
  base-api-hono does.
- **Routes:** mounted at `/api/auth/*` (`authHttpService().registerAuthRoutes(router)`, as
  in base-api-hono). Cookie prefix and name come from `apps/server/src/project.ts`.

### Workspaces and per-project access

- **Workspaces:** every project belongs to a **workspace** (better-auth organization).
  - Locally there is one, created on first run and named after the admin (e.g.
    "Ada's workspace").
  - Add `projects.workspace_id` (migration). Existing projects go into it.
- **Project members:** new table `project_members (project, user_id, role, added_by,
  created_at)`, with `role` = `owner` | `member` | `viewer`.
  - `owner`: everything, including members, settings, rename and remove.
  - `member`: run, resume, merge, clean, create and edit issues, move cards, comment,
    approve.
  - `viewer`: read only.
  - The instance `admin` can see and do everything on every project.
- **Who gets added:** whoever registers a project (`akoso init`/`add`) becomes its owner.
  `akoso init` from the CLI uses the CLI's user (see API keys below). Before any user
  exists, projects are owned once the admin is created.
- **One permission check:** `packages/core/src/services/access.ts` with
  `newAccessService(repo)`. It provides `can(user, project, action)`,
  `visibleProjects(user)` and `assertCan(...)`. Actions come from a single table (one
  place to read the rules):
  `view`, `run`, `edit_issue`, `move`, `comment`, `approve`, `manage_members`,
  `settings`, `remove`.
- **Server:**
  - Middleware `requireUser`.
  - Every route that names a project calls `access.assertCan`.
  - A project you cannot see returns **404**, not 403, so names don't leak.
  - Every list (`/api/projects`, `/api/issues`, `/api/runs`, `/api/activity`, problems,
    costs, …) is filtered by `visibleProjects`.
  - The SSE stream sends only a version number (keep it that way). Clients refetch the
    filtered lists.
- **Attribution:** comments (`author` = user name, `author_kind = 'human'`), card moves,
  issue edits, run actions and approvals (`decided_by`) record the user, and so does the
  activity feed.

### First run, local use and the old token

- **First run:** if there are no users, the dashboard shows `/setup` (create the admin:
  name, email, password).
  - Allowed from loopback.
  - From any other address it requires a one-time setup code that `akoso ui` prints to
    its log.
- **Local bypass:** `auth.local_bypass` (config, default **true**). Requests from
  127.0.0.1/::1 with no session act as the admin, so on your own machine you are never
  asked to log in. Set it to false to always require login.
- **The old shared token:** `ui-token` / `AKOSO_TOKEN` keeps working **only until the
  admin exists**. After setup it is refused, with a message to use a login or an API key.
  Delete the token file at setup.

### CLI

- **Users:**
  - `akoso user add <email> [--name N] [--admin]` creates an invite. It prints a one-time
    link (valid 7 days) where the person sets their password.
  - `akoso user list`
  - `akoso user remove <email>`
  - `akoso user reset-password <email>` prints a reset link
- **Access:**
  - `akoso access <project>` lists members
  - `akoso access grant <project> <email> <owner|member|viewer>`
  - `akoso access revoke <project> <email>`
- **API keys:**
  - `akoso key new [--name N]` prints the key once; `akoso key list`; `akoso key revoke <id>`
  - The CLI on the same machine talks to the database directly as the admin.
  - Remote use (another machine) sends `Authorization: Bearer <key>`.

### Web

- Pages:
  - `/login`
  - `/setup`
  - `/invite/:token` (set name and password)
  - `/reset/:token`
- **Sidebar footer:** the user's name and email, plus Sign out.
- **Project page:** a **Members** tab. Owners add people by email (an existing user, or
  create an invite), change roles and remove people. Others see the list.
- **Settings:** a **Users** section (admin only) with users, invites, roles and API keys.
- Buttons a role cannot use are hidden. The server still enforces every rule.
- Everything works at 390px.

### Room for the cloud (do not build hosting now)

Do these so a hosted Akoso can be added later without a rewrite:

- `server.base_url` and `server.trusted_origins` in config. Use secure cookies when
  `base_url` is https. Nothing hardcodes localhost.
- Every query that lists projects goes through workspace + membership. Never "all
  rows".
- All SQL stays in repositories (T9), so another store could be added behind the same
  interfaces.
- Email is behind `EmailService`. Social login is behind config.
- Write a short `docs/CLOUD.md`: what a hosted version would add and what it would change
  (a control plane with workspaces and users, and agents running next to the repos on
  users' machines or runners, talking back over an API key). It is a design note, not
  a promise.

### Tests

- The role matrix as one table-driven test: for each action and role, the expected status
  code on the real routes.
- A non-member gets 404 on a project's routes and does not see it in any list.
- Setup:
  - works from loopback
  - needs the code from elsewhere
  - only works once
- Login, logout, invite accept, password reset, and an API key on a remote request.
- Local bypass on and off.
- The old token is accepted before setup and refused after.
- Migrations run on an existing `akoso.db` and keep projects, issues and runs. Projects
  land in the default workspace with the admin as owner.

Accept:
- `bun run check` is clean
- On this machine, `akoso ui` still opens without a login on 127.0.0.1
- From a phone on the LAN you sign in with email and password
- A viewer you invite to one project sees only that project and cannot move its cards

## T10. "Needs you" diagnosis (P0.13) — DONE

Port `aroom/agentroom/diagnose.py` (read all of it) to `packages/core/src/services/diagnosis.ts`.

- Every stuck task and every project-level blocker becomes a `Problem`
  `{ id, project, task?, kind, headline, summary, next, actions[], primary, excerpt }`.
  The kinds are aroom's: merge conflict (with `conflictFiles`), failing checks,
  verifier findings, agent error, quota, stalled, dirty main checkout, failed push,
  and missing CLI. Use plain words, and give the evidence from the run's logs
  (`failedCheckLogs`, verify.md, the runner error).
- `agentFixNote(problem, run)`: the note handed to an agent when you click "Let an agent fix it".
- API: `GET /api/problems?project=` and `GET /api/problems/:id` (the full detail with logs).
- Web: the inbox uses it. Each card shows the headline, summary, next step, an
  excerpt and its action buttons (resolve, agent-fix, retry, merge, clean, open the
  file). Replace the current 3-kind `ProblemCard`.

Tests: one per kind, each built from a real failing run made with the mock runner.

## T11. Conflict resolver (P0.13) — DONE

Port `aroom/agentroom/conflicts.py`. Everything happens in the task's own worktree,
never in the main checkout. The steps:

- `status`
- `start` (`git merge --no-commit <base>`)
- `file(path)` returns ours, theirs, and the working copy with markers
- `resolve(path, 'ours'|'theirs'|'content'|'delete', content?)` then `git add`
- `finish(message)` refuses while unmerged paths or conflict markers remain, then commits
- `abort`

Put the git parts in `packages/git` and the workflow in `packages/core/src/services/conflict.ts`.

API: `/api/projects/:p/issues/:key/conflicts` (`GET` status; `POST start|finish|abort`;
`GET` and `PUT` `files/*path`).

Web: a resolver page reached from the merge-conflict problem. It lists files and has a
three-way view (ours / theirs / editable result) with "Keep task", "Keep base", "Save" and
"Delete" buttons. Then "Finish and merge" or "Finish and re-verify". It must work on a 390px
screen: tabs instead of three columns.

Tests: make a real conflict in a temp repo, resolve one file each way, finish, then check
that `mergeTask` is clean.

## T12. Live preview (P0.13) — DONE

Port `aroom/agentroom/preview.py`: run the project's dev server (`commands.preview`
in the config, with `port`) so the dashboard can link to the live app.

- `start`, `stop`, `restart`, `status` (with a pid, port, and whether it is up via a TCP connect) and `tail(lines)`
- A detached process named `akoso-preview-<project>` (`setProcessTitle`) that
  outlives the server
- State in the DB (a new table, `previews`)

API: `/api/projects/:p/preview` (GET status and log tail; POST start/stop/restart).

Web: a preview card on the project overview with an Open link (host from the request, so it works from a phone) and the log tail.

Tests use `commands.preview = 'bun -e "Bun.serve({port: X, fetch: () => new Response(\'ok\')})"'`.

## T13. Project chat (P0.13) — DONE

Port `aroom/agentroom/chat.py`: a per-project chat agent, separate from task runs,
which runs in the main checkout with `readonly` instructions unless you say otherwise.

- `send(project, message)` stores the message and starts a turn in the background. A turn
  resumes the runner's session (`resumeSession`), so the conversation carries on.
- Messages go in a new `chat_messages` table: role, text, run events, cost.
- Streaming goes through the change feed.
- Use the `agents.chat` role from the config, falling back to the builder's runner.

API: `GET /api/projects/:p/chat`, `POST /api/projects/:p/chat` and `DELETE` (start a new session).

Web: a chat page with a message list, tool calls collapsed, markdown, and a composer
(Cmd+Enter). It must be usable on a phone.

Tests use the mock runner, and check that the second message resumes the first session.

## T14. External agent sessions (P0.13) — DONE

Port `aroom/agentroom/sessions.py`. It is **read-only**: it never attaches to or controls
another process. It lists live Claude Code sessions (`claude agents --json`, cached for
15s) and parses each one's JSONL transcript (last 120 events).

- Sessions are matched to registered projects by cwd. Sessions in unregistered folders
  are listed separately.
- Put it in `adapters/runners/claude` as an optional `sessions()` capability on the
  runner adapter, so other runners can add theirs later.

API: `GET /api/sessions` and `GET /api/sessions/:id`.

Web: a section on the overview, and a detail sheet.

Tests use fixture transcripts and a fake `claude` script on PATH.

## T15. Cutover from aroom (end of Phase 0) — DONE

- `akoso import aroom`:
  - reads aroom's registry (`~/.config/agentroom` or wherever `aroom/agentroom/config.py`
    keeps it) and each repo's `.agent/config.json`
  - registers the projects, imports issues from their task files, and imports blocked
    states and the last run per task as history (state, verdict, cost)
  - is idempotent
  - **never writes into aroom's files**
- `docs/CUTOVER.md` explains how to run both side by side, how to stop aroom's services,
  how to turn on autopilot in Akoso one project at a time, and how to roll back.
- Walk through every aroom page and endpoint against Akoso and list what is
  missing at the end of `docs/PORTING.md`. It should be empty before you tick P0.13.

Accept: on a copy of a real aroom project in a temp dir, after the import, the board
shows the same open, done and blocked tasks as aroom's dashboard.

---

## Phase 1: Team

## T16. Named agents (P1.1) — DONE

- `.akoso/agents/<name>.md` in each repo, with frontmatter (`role`, `runner`, `model`,
  `skills[]`, `manager?`, `timeout_min?`) and a body of instructions that is added to
  every prompt for that agent.
- `akoso init` writes the default team: builder, verifier and researcher, which
  match the current `agents` config. Existing `agents` config keeps working, with the
  files taking precedence.
- Repository plus service: `agents` (a new table, synced from the files and keyed by
  project+name, with a `paused` flag). Issues can be assigned to a named agent. The
  pipeline uses the assignee's runner, model and instructions for the builder role.
- CLI: `akoso agents [-p]` and `akoso agents show <name>`.
- API and web: an agents page per project, and an agent picker on the card sheet.

## T17. Agent tools (P1.2) — DONE

From inside a run (where `AKOSO_PROJECT`, `AKOSO_TASK` and `AKOSO_RUN_ID` are set), an agent can call:

- `akoso agent issue new "title" [--body] [--blocks KEY] [--label]` — files a follow-up
  issue, with `created_by` set to the agent
- `akoso agent comment "text"` — posts on its own task's thread
- `akoso agent block KEY` — marks that its task is blocked by KEY
- `akoso agent ask "question"` — posts the question and pauses the run (T18 resumes it)

Also add an MCP server (`apps/mcp`, stdio, using `@modelcontextprotocol/sdk`) with the
same four tools, run as `akoso mcp`.

The builder prompt mentions the tools. The Claude runner adds the MCP server with `--mcp-config`.

Tests: the CLI commands with a fake run env, and an MCP client calling each tool.

## T18. Threads that resume runs (P1.3) — DONE

- `ask` sets the run to state `waiting` (add it to `RunState` and the board's In review
  column, with an amber "question" badge) and stops the agent process cleanly. Store the
  question and the session id.
- When a person replies on the thread (web, CLI `akoso comment KEY "…"`, or a GitHub
  comment via the source), the scheduler resumes the same run in the same worktree with
  the runner's `resumeSession`. The reply is the prompt: "A person answered: …".
- Questions show in the inbox as a "question" problem with a reply box.

Tests: the mock runner asks (add `AKOSO_MOCK_ASK=1`), a reply is posted, and the run
resumes and finishes with the same session id.

## T19. Cost views (P1.4) — DONE

- `costs` already has rows per session. Add a cost service: totals by agent, issue, project,
  runner/model and month, plus tokens.
- CLI: `akoso costs [-p] [--by agent|issue|model|month] [--json]`.
- API: `GET /api/costs?project&by&from&to`.
- Web: a costs page with totals and a bar chart by month (plain SVG, no chart library),
  plus per-issue cost on the card sheet.

## T20. Retention, prune, backup (P1.5) — DONE

- Config: `retention: { runs_days: 30, keep_last_per_task: 3 }`.
- `akoso prune [--dry-run]` deletes old run folders and event files (never the latest
  per task, nor any active run) and vacuums the DB.
- `akoso backup [path]` takes a consistent SQLite copy (`VACUUM INTO`) and a tar of
  the config. `akoso restore <file>` refuses while any service is running.
- The supervisor prunes daily.

---

## Phase 2: Autonomy

## T21. Goals (P2.1) — DONE

- Tables `goals` (id, project or null for the mission, parent_id, title, body, status,
  owner agent) and `issues.goal_id`.
- The mission is a project-less goal, and project goals hang under it.
- Every brief gets a "Why this matters" section with the goal chain (mission →
  project goal → issue).
- CLI: `akoso goal new|list|show|link KEY GOAL`.
- API, plus web: a goals page (a tree with progress = done/total issues).

## T22. Lead agent (P2.2) — DONE

- A `lead` agent role (named agent with `role: lead`). `akoso plan <goal>` (and a
  button on the goal) runs the lead in the main checkout, read-only. It writes a plan as
  draft issues: status `backlog`, label `draft`, linked to the goal, with blockers and
  suggested assignees.
- Drafts need approval (an approval of kind `plan`, from T26; until then, a "Approve
  plan" button moves them all to `todo`).
- Prompt template in `pipeline/prompts.ts`.

Tests use a mock runner that emits a JSON plan.

## T23. Heartbeats (P2.3) — DONE

- A named agent can have a `heartbeat` (every N minutes) and wake triggers: `assigned`,
  `commented`, `approved`.
- On a wake, the agent gets a short prompt with its open assigned issues, new comments
  and decisions. It can act through the agent tools (T17).
- Heartbeat runs are runs with kind `heartbeat` and are not tied to a task.
- The scheduler fires them, with one at a time per agent, and skips paused agents and
  agents over budget (once T25 exists).

## T24. Routines (P2.4) — DONE

- Table `routines` (project, name, cron, webhook secret, issue template, assignee, enabled).
- Cron uses a small parser (5 fields) in `packages/shared`, tested on its own.
- A webhook at `POST /hooks/routines/:id` checks an HMAC signature with the secret.
- A trigger creates an issue from the template (with `{{date}}` and `{{payload.x}}`) and
  wakes its agent.
- CLI, API, and a routines page.

---

## Phase 3: Control

## T25. Budgets (P3.1) — DONE

- Table `budgets` (scope: agent, project or portfolio; monthly cap in USD).
- At 80%: an activity entry, an inbox warning, and a `budget.warning` event.
- At 100%: the scheduler stops starting work in that scope, and running work finishes.
  It shows as a "budget" problem with "Raise cap" and "Override once" actions (the
  override goes through approvals, T26).
- CLI, API, plus budget bars on the costs page.

## T26. Approvals (P3.2) — DONE

- The `approvals` table already exists. Kinds: `plan` (T22), `agent` (a new named agent
  created by the lead), `merge` (when `limits.auto_merge` is false, a passed run makes a
  merge approval instead of waiting silently) and `budget` (an override).
- Decisions: approve, reject, or revise (with a note sent back to the requester agent).
- CLI: `akoso approvals`, `akoso approve|reject|revise <id> [--note]`.
- Inbox section, plus a badge in the top bar. Decisions wake the requester (T23).

## T27. Execution policy (P3.3) — DONE

- Per-label review stages in config:
  `policy: { "security": ["verifier", "security-reviewer"], "docs": [] }`. Stages are
  named agents that run in order after the builder, each writing verify-style output.
  An empty list skips verification.
- Agent controls: pause, resume, reassign (move the agent's open issues to another
  agent) and terminate (stop its live runs and mark it paused). Available from the CLI,
  API and the agents page.

## T28. Config history (P3.4) — DONE

- Every config write (`setConfigKey`, the agents files, settings from the web) stores a
  snapshot in `config_history` (who, when, diff).
- `akoso config history [-p]` and `akoso config rollback <id>`.
- A settings page tab with the diff view and Roll back.

---

## Phase 4: Runtimes

## T29. More runners (P4.1) — DONE

Add adapters under `adapters/runners/`. Each one is a `defineCliRunner` with a
`parseLine` and fixture tests, in the same way as claude and opencode:

- `codex` (`codex exec --json`)
- `gemini` (Gemini CLI, `--output-format stream-json`)
- `cursor` (cursor-agent, `--output-format stream-json`)
- `process` (any command; plain text lines become events)
- `http` (POST the prompt to a URL and stream SSE back)

Read each CLI's own docs or `--help` for the flags. Never run them in tests. `doctor`
lists them all.

## T30. Session resume across heartbeats (P4.2) — DONE

Store the runner session per agent and issue (`agent_sessions`). Heartbeats, T18 replies
and fix rounds resume it when the runner supports it (add `capabilities.resume` to the
adapter contract), and start fresh when it fails or is older than a config limit.

## T31. Skills manager (P4.3) — DONE

- A shared library of `SKILL.md` folders at `<config>/skills/`, plus per-repo
  `.akoso/skills/`.
- An agent's `skills[]` are synced into the worktree before a run, where its runner looks
  for them (`.claude/skills/` for claude; documented per adapter via an optional
  `skillsDir` in the adapter).
- CLI: `akoso skills list|add <path|git url>|remove`.
- A web list.

## T32. Secrets (P4.4) — DONE

- Per-project secrets are encrypted with a key in `<config>/secret.key` (mode 0600,
  AES-GCM via WebCrypto) and stored in a `secrets` table.
- They are injected as env vars at spawn time, and masked in logs and events (replace
  values with `***`).
- CLI: `akoso secret set|list|remove` (`set` reads stdin, never argv). The web settings
  page can set a value and shows names only, never values.

---

## Phase 5: Organization

## T33. Portfolios (P5.1) — DONE

A `portfolios` table, and `projects.portfolio_id`. A portfolio has a mission goal (T21),
a budget (T25) and an org chart (agents with `manager`, T16). It has its own
board and overview, which combine its projects.

## T34. Organization UI (P5.2) — DONE

Pages:

- **org chart:** agents by manager, with status and current task
- **goals tree:** with progress
- **costs and budgets**
- **approvals**
- **routines**

Also a Cmd-K palette searching issues, runs, comments and agents with SQLite FTS5 (a new
migration with FTS tables kept in sync by triggers). Everything must work at 390px.

## T35. Templates (P5.3) — DONE

`akoso template export [-p] > team.json` and `akoso template import team.json -p X`:
agents, skills, routines, policy and budgets, **never secrets** (a test checks this).
A web page lists and imports templates.

## T36. Multi-user (P5.4) — moved

Moved up and expanded as **T9b** (users, login and per-project access). Nothing to do here.

---

## Phase 6: Ecosystem

## T37. Plugin UI and routes (P6.1) — DONE

Plugin API v2 in `packages/plugin-sdk`:

- `routes(router, server)` mounts under `/api/plugins/<id>/`
- `panels: [{ id, title, placement: 'overview'|'card'|'project', url }]` renders in the web
  as sandboxed iframes, served by the plugin's route
- the version is checked at load

Add an example plugin in `plugins/example` with a panel and a route, plus tests.

## T38. MCP per agent (P6.2) — DONE

Named agents get `mcp: { <name>: { command, args, env } }`. It is written to the
runner's MCP config for that run (claude `--mcp-config`, opencode config). The akoso
MCP server from T17 is always included. Secrets (T32) can be referenced as `${secret:NAME}`.

## T39. OpenTelemetry (P6.3) — DONE

Opt-in (`telemetry.otlp_endpoint` in config, off by default): export traces for runs,
sessions, checks and merges, and metrics for tokens and cost, with OTLP over HTTP
(implement the JSON protocol directly, without the SDK). Test it against a local fake
collector.

## T40. Release 1.0 — DONE

- Update README, ARCHITECTURE, PORTING and CUTOVER to match the code.
- `akoso --version` → 1.0.0. Release builds for every target, run through CI, with a
  GitHub release from a tag (`.github/workflows/release.yml`).
- A final pass:
  - `bun run check` on all three OSes
  - an install on a clean machine, using `install.sh` and `install.ps1`
  - one real project run end to end with autopilot
- Tick every roadmap item and mark aroom as retired in its README (the only edit ever
  made to aroom, and only after you confirm in `docs/CUTOVER.md` that the cutover is done).

## Phase 7: Fixes found while writing the docs

Found with the demo install from `apps/docs/scripts/seed-demo.sh` (mock runners). To
see them, run that script, then `akoso_demo ui --port 4600` from its `env.sh`. Each
fix gets a test. If a fix changes what a page looks like, rerun
`apps/docs/scripts/screenshots.ts` and update that page's doc under `apps/docs/docs/pages/`.

## T41. Overview agrees with Needs you — DONE

Overview shows "All clear / Nothing is waiting on you" while the sidebar's Needs you and
Approvals counts are 2. Overview must use the same counts as the sidebar (problems,
open questions and pending approvals). When something is waiting, show how many and
link to `/inbox` and `/approvals`.

## T42. Agent questions appear in Needs you — DONE

A run that is waiting on an agent's question (issue T-1 in the demo, from
`AKOSO_MOCK_ASK`) shows on the board card but not in Needs you, which lists only
approvals. List open questions in Needs you with the question text and a box to answer
it, using the same answer endpoint as the card sheet. Count them in the sidebar badge.

## T43. "Running" counts only running runs — DONE

Overview says "1 running" while the sidebar says "Nothing running". In the demo, the
extra one is a run that passed and is waiting to merge. Count only runs whose status
is running. Show passed runs waiting to merge as "ready to merge", or leave them out.

## T44. Sidebar fits a short window — DONE (ddd4497)

At 1440×900 the project list in the sidebar is hidden behind the footer (theme, Help,
user). Make the navigation scroll on its own and keep the footer pinned, so every
project can be reached at heights down to 700px.

## T45. Search shows readable run results — DONE

Search results for runs show a raw JSON snippet. Show the run's task title, its
project, its status and when it ran. If you keep a text snippet, take it from the
summary text, not the stored JSON.

## T46. Example plugin is off by default — DONE

The example plugin's panels show on Overview and on project pages in every install,
because `apps/cli/src/context.ts` registers it every time. Register it only when it is
listed in config (for example `plugins: ["@akoso/plugin-example"]`), and keep it in the
plugin tests. A fresh install and `akoso init` must not enable it.

## Not done yet, needs a person

- One live Claude Code run, in a scratch folder (the permission system blocks the agent
  from launching Claude unattended):
  `akoso agent claude "Read README.md and summarise it" --model haiku --cwd <scratch dir>`
  It should stream tool calls and record a cost row (`akoso runs`).
