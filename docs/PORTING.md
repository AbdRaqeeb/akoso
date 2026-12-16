# Porting aroom to Akoso

aroom (Python, ~8,600 lines) keeps running the real projects, with bug fixes
only, until Akoso matches it on a test repo. Then the projects switch over
and aroom is archived.

## Module map

| aroom (Python) | Akoso (TypeScript) | Notes |
| --- | --- | --- |
| `util.py`, `osutil.py` | `packages/shared` (+ `process.ts`) | Spawn via login bash, kill process tree, Git Bash on Windows, UTF-8 decoding with replacement |
| `config.py` | `packages/config` (new) | Registry and project config in SQLite; `.akoso/config.json` in each repo; imports `.agent/config.json` |
| `tasks.py` | `adapters/sources/{markdown,files,github}` | Become importers into native issues; ticks written back |
| `gitops.py`, `conflicts.py` | `packages/git` (new) | Worktrees, squash merge, reset on conflict, push (never forced), inventory |
| `runners.py` | `packages/core/runner-host.ts` + `adapters/runners/{claude,opencode,mock}` | Host spawns CLI runners; adapters only build the command and parse lines |
| `models.py` | `listModels()` on each runner | |
| `pipeline.py` | `packages/core/pipeline` | Brief → research → build → checks → verify → fix → integration gate → merge → push |
| `async_loop.py` | `packages/core/scheduler` | Builder and verifier pools, serialized merge queue, reboot recovery |
| `supervisor.py` | `packages/core/supervisor` | Stall detection, model rotation, requeue/block; later heartbeats and budgets |
| `diagnose.py` | `packages/core/src/services/diagnosis.ts` | Plain-language problem + evidence + fix |
| `activity.py` | `activity` table | |
| `chat.py` | `packages/core/src/services/chat.ts` | Per-project agent chat; later chat with any agent |
| `sessions.py` | `adapters/runners/claude` (session discovery) | Read-only view of Claude sessions Akoso did not start |
| `preview.py` | `packages/preview` (new) | |
| `auth.py`, `ui.py` | `apps/server` (Hono) | Same `/api/*` endpoints so the dashboard ports unchanged |
| `web/` | `apps/web` | Copied, then extended with the board |
| `cli.py` | `apps/cli` | Same commands, `akoso` instead of `aroom` |
| `templates/*.md` | `packages/core/prompts/` | Builder, verifier, researcher prompts |
| `install.sh`, `install.ps1` | `scripts/` | Download the release executable for the platform; service setup (systemd, launchd, Task Scheduler) |

## Behaviour that must survive

Each was a real bug fix in aroom; each needs a test in the port.

- A run is stalled when its process died or its artifact folder had no writes for 20 minutes.
- Reboot recovery: active builds go back to fixing, verifications to built, merges to passed.
- Zombie PIDs count as dead, so locks recover after a reboot.
- Per-task locks; a manual run and the scheduler never take the same task.
- One merge at a time per project; a squash-merge conflict resets the base
  (there is no MERGE_HEAD to abort), requeues once for the builder, then needs a human.
- Pre-merge integration gate: merge the current base into the worktree, run
  `pre_merge` checks, abort the merge.
- After a merge, confirm the task is really ticked.
- Push is fast-forward only, never forced, retried by the scheduler.
- Quota, rate-limit, model-unavailable and billing errors rotate models; when
  all are exhausted, wait 15 minutes; rotation clears `retry_after`.
- A verifier that exits nonzero without writing verify.md is an error, not a pass.
- Verifiers never run the project-wide e2e suite.
- Missing CLIs never crash state building; output is decoded as UTF-8 with replacement.
- Windows: output read without `select()`, atomic file replace retried while
  another process has the file open, services restart within a minute after a crash.
- Dashboard: access token required when not bound to 127.0.0.1; preview
  links pointing at localhost are rewritten to the dashboard's host.
- While both tools run the same project, they must not share worktrees or
  branches: Akoso uses its own worktree folder and the `akoso/<task>` branch prefix (aroom uses `agent/<task>`).
- Process names: `akoso-ui`, `akoso-supervisor`, `akoso-build`, … (`process.title`).

## Deliberate differences

- Plan lines that start with `~~` or 🔒 (for example `- [ ] ~~T-034 …~~ dropped`)
  were skipped by aroom's parser; they are now imported as cancelled or
  blocked issues so the board can show them. Every other line parses the same:
  checked against aworin (115 tasks) and sureplug (93 tasks), identical.
- The dashboard listens on port 4500 (aroom: 4400) so both can run during the
  switch-over. Token, cookie (`akoso_session`), `?token=` links, login page
  and the same-origin check on writes work as in aroom; the token file is
  `<config>/ui-token` and `AKOSO_TOKEN` overrides it.
- Dashboards update from a server-sent event stream (`/api/changes`) that fires
  on any database write, including other processes (via `PRAGMA data_version`),
  instead of polling every few seconds. They fall back to polling if it drops.
- Order within a board column is the order agents take work in: dragging a
  card up the To do column makes it next.
- Diagnosis stores the last push result in `<data>/runs/<project>/push.json` and
  the supervisor's block reason on the issue (`blocked_reason` / `blocked_at`),
  instead of `<repo>/.agent/push.json` and `<repo>/.agent/blocked.json`. A missing
  agent CLI is classified as its own runner error kind (`missing_cli`).
- Run artifacts (brief, logs, events, diff, verify.md) live in
  `<data>/runs/<project>/<task>/<run id>` instead of `<repo>/.agent/runs/<task>`,
  so each attempt keeps its own folder and the repo stays clean. Run state is
  in the `runs` table instead of run.json.
- When a run ends in needs-human or failed, the reason is also posted to the
  issue's thread, so it shows on the card.
- Prompts end with `AKOSO_DONE` instead of `AGENT_ROOM_DONE`.
- The scheduler runs in process: each builder, verifier and merge lane is a promise with its own `AbortController` instead of a child process, and active runs carry the scheduler's pid (recovery treats a run with this process's pid and no lane as orphaned).
- Chat works in process (like the scheduler) and runs in the project's main checkout, separate from task runs; transcripts, events, cost, the runner session id and turn status live in `chat_messages` / `chat_state`, and per-turn logs/events in `<data>/chat/<project>/<message id>`. The first message prepends read-only instructions; later messages resume the runner session. `DELETE /api/projects/:p/chat` starts a new session and clears the transcript.
- Users and access (T9b): the old shared token only works until the admin exists; after `/setup` people sign in with email and password (session cookie `akoso_session`) or an API key. Loopback keeps the local bypass by default, while non-loopback first-run setup needs the one-time code printed by `akoso ui`. Projects belong to a workspace and have per-project roles (`owner`, `member`, `viewer`; instance `admin` sees all); a project a user cannot see returns 404. Invites (7 days) and password resets (1 hour) are one-time links, and email is logged by default. The dashboard has `/login`, `/setup`, `/invite/:token`, `/reset/:token`, a Members tab, and admin-only Users/Invites/API keys in Settings. Hosted plans are only a design note for now: see [CLOUD.md](CLOUD.md).

## Order

See Phase 0 in [ROADMAP.md](ROADMAP.md).
