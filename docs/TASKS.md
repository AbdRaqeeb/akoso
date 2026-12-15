# Tasks for the next agent

Work through these in order. Each one is small enough for one session.
Read `AGENTS.md`, `docs/ROADMAP.md`, `docs/PORTING.md` and `docs/ARCHITECTURE.md`
first. The Python original is in `~/dev/apps/aroom/agentroom/` (read it; never edit it).

Rules for every task:

- Branch `p0.X-name` from `main`, commit with a clear message, run `bun run check`
  (Biome + tsc + bun test) until it is clean, then fast-forward `main` and push.
- Never run a real agent CLI (`claude`, `opencode`) in tests: use the mock runner
  (`adapters/runners/mock`) or a fake CLI script (see `packages/core/tests/runner-host.test.ts`).
- Tests use temp dirs and set `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `LOCALAPPDATA` and
  `ALAKOSO_DB` so they never touch real data (see `packages/core/tests/pipeline.test.ts`).
- Tick the roadmap item when done, and note behaviour changes in `docs/PORTING.md`.

## State when this was written

- Done and on `main`: P0.1–P0.11 (store, config, git, issues, sources, server and
  board, runner host and Claude/OpenCode adapters, the pipeline). 132 tests pass.
- Branch `p0.12-scheduler-wip` has **untested** changes to
  `packages/core/src/pipeline/task.ts`. Start T1 from that branch:
  - `PipelineError` has an optional `kind` (quota, rate_limit, …)
  - `TRANSIENT` regex and `isTransient(run)`
  - `RunTaskOptions.continueRound`; `--resume` now continues the same run row
    (same events folder, counters, round and open findings) instead of creating a new one
  - a failed run stores `data.error_kind`
  - Still to do there: pass `checked.error?.kind` into the `PipelineError` thrown
    when the verifier fails without writing verify.md (search for `verifier failed:`).
- CI: Linux and Windows pass. The macOS job never gets a runner (cancelled with
  no steps run): GitHub's macOS minutes for private repos. Not a code problem.

---

## T1. Finish the resume changes (P0.12, part 1)

1. Apply the verifier `kind` change above.
2. Tests in `packages/core/tests/pipeline.test.ts`:
   - resume reuses the run: same `run.id`, `artifactDir` and events file, `resume_count` goes up
   - `continueRound: true` keeps `data.round` and passes `data.issues` into the builder's
     fix round (check the builder's prompt: the mock writes the prompt into
     `alakoso-mock/<task>.md`)
   - a builder failure with `error.kind = 'quota'` stores `error_kind: 'quota'`, and
     `isTransient(run)` is true; a plain failure is not transient
3. Fix whatever the existing tests now catch.

Accept: `bun run check` clean.

## T2. `verifyTask` (P0.12, part 2)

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
gives `passed` and the card is in In review. With `ALAKOSO_MOCK_FAIL_FIRST=1` it gives
`fixing`, and the issue text mentions the mock blocker.

## T3. The scheduler (P0.12, part 3)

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
2. **Stalls**: a lane whose run folder (`newestMtime` from `@alakoso/shared`) and start time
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

## T4. Supervisor and CLI (P0.12, part 4)

- `packages/core/src/supervisor.ts`: `Supervisor` runs one `Scheduler` per registered managed
  project with `limits.autopilot`. It rereads the project list every minute, starts or stops
  schedulers as autopilot changes, catches and logs tick errors (one project never stops the
  others), and restarts a scheduler that has not ticked for 10 minutes.
- CLI (`apps/cli/src/commands/`):
  - `alakoso start <project>` sets `limits.autopilot = true` (use `setConfigKey` from
    `@alakoso/config`, then commit the config)
  - `alakoso pause <project>` sets it to false
  - `alakoso supervise [--once]` runs the supervisor in the foreground, with
    `setProcessTitle('supervisor')`
  - `alakoso verify <task>` runs `verifyTask`
- Tick P0.12 in `docs/ROADMAP.md`.

## T5. Dashboard parity: runs (P0.13, part 1)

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

## T6. Dashboard parity: the rest (P0.13, part 2)

Port the remaining aroom pages from `aroom/web/src/routes`: overview, inbox ("needs you":
blocked issues and failed runs, with the reason and buttons to fix them), activity, git,
and settings (models per role, autopilot toggle, fallbacks).

Add a bottom tab bar on phones. When you do, restore the 84px bottom padding in `board.tsx`
and `toast.tsx`.

## T7. Install and services (P0.14)

Port `aroom` install and service files:

- systemd user units on Linux, launchd on macOS, Task Scheduler on Windows
- for `alakoso ui` and `alakoso supervise`
- `alakoso install` and `alakoso uninstall`
- The release build is `bun run build` → `dist/alakoso` plus `dist/web`.

Accept: on a fresh machine, the install puts the binary on PATH and both services come back
after a reboot.

## Not done yet, needs a person

- One live Claude Code run, in a scratch folder (the permission system blocks the agent
  from launching Claude unattended):
  `alakoso agent claude "Read README.md and summarise it" --model haiku --cwd <scratch dir>`
  It should stream tool calls and record a cost row (`alakoso runs`).
