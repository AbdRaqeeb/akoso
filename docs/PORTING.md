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
| `runners.py` | `packages/core/runner-host.ts` + `adapters/runners/{claude,opencode,codex,gemini,cursor,process,http,mock}` | Host spawns CLI runners; adapters only build the command and parse lines (HTTP streams SSE) |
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
- Named agents (T16): `.akoso/agents/<name>.md` carries frontmatter (`role`, `runner`, `model`, `skills[]`, `manager`, `timeout_min`) and an instructions body. `akoso init` writes the default builder/verifier/researcher team; the legacy `agents` config still works as a fallback, with files taking precedence. Sync mirrors files plus config fallbacks into the `agents` table (keyed by project + name) and keeps the `paused` flag. An issue assignee names an agent; the builder role uses that agent's runner, model, timeout and instructions, and role files add their instructions to verifier/researcher prompts too. CLI `akoso agents [-p]` / `akoso agents show <name>`, API `/api/projects/:project/agents`, the project Agents tab and the card-sheet agent picker expose the team.
- Agent tools (T17): inside a run (`AKOSO_PROJECT`, `AKOSO_TASK`, `AKOSO_RUN_ID`) an agent can call `akoso agent issue new` (a follow-up with `created_by`/`source` set to the agent; `--blocks KEY` marks it blocked by KEY), `comment`, `block KEY`, or `ask` (posts the question and sets the run state to `waiting` for T18 to resume). The same four tools are served over MCP stdio by `akoso mcp` (`issue_new`, `comment`, `block`, `ask`), and Claude runs get that server through `--mcp-config` with a per-run config file. Agent names are free-text attribution in `issues.created_by`/`updated_by` and `activity.actor` (schema v8 drops the user foreign keys on those columns).
- Threads resume runs (T18): `ask` stores the question, session id and pauses a run in state `waiting` (issue in `in_review`, amber question badge on the board), and the run process is stopped cleanly once the run row says `waiting` (an adapter can also emit an `ask` event). A human reply on the task thread — web/API comment, `akoso comment KEY "…"` (and `akoso issue comment`), or a source comment fetched by `akoso sync` for a waiting task — is claimed atomically by the scheduler (or the inbox `answer` action) and resumes the same run row and worktree through the runner's `resumeSession` with the prompt `A person answered: …`; the issue moves back to `in_progress` and the question marker is cleared. Waiting runs show in the inbox as a `question` problem with a reply box (members/owners only). `AKOSO_MOCK_ASK=1` makes the mock builder ask on its first turn and then finish on resume with the same session id.
- Chat works in process (like the scheduler) and runs in the project's main checkout, separate from task runs; transcripts, events, cost, the runner session id and turn status live in `chat_messages` / `chat_state`, and per-turn logs/events in `<data>/chat/<project>/<message id>`. The first message prepends read-only instructions; later messages resume the runner session. `DELETE /api/projects/:p/chat` starts a new session and clears the transcript.
- Cutover import (T15): `akoso import aroom` reads aroom's registry (`$XDG_CONFIG_HOME/agent-room/registry.json`, or `--from`), each repo's `.agent/config.json`, task files, `.agent/blocked.json` and `.agent/runs/*/run.json`. It registers projects, syncs tasks into issues (preserving open/done/cancelled/blocked, including `blocked.json` reasons and timestamps), and records each task's last aroom run as history (state, step, verdict, error/checks, cost and a cost row). It is idempotent and never writes aroom files; imported run rows deliberately keep no aroom worktree/artifact paths so Akoso actions cannot touch aroom's worktrees. It does not write `.akoso/config.json`: Akoso uses the `.agent/config.json` fallback until a config change (such as `akoso start`) creates the new file.
- Cost views (T19): `akoso costs`, `GET /api/costs` and the `/costs` page read the per-session `costs` table (no schema change) and report totals, grouped buckets by agent/issue/project/runner-model/month and a monthly series, including input/output/cached/total tokens and distinct runs. `from`/`to` are inclusive UTC dates and the API/CLI default to grouping by agent. A named agent assigned to a builder records its name on the cost row; older rows keep the role label. The page has totals, a plain SVG monthly bar chart and a breakdown table, and the card sheet shows the issue's total cost and tokens.
- Retention and backups (T20): `settings.json` has `retention: { runs_days: 30, keep_last_per_task: 3 }`. `akoso prune [--dry-run]` removes run artifact folders (including their `events.ndjson` and logs) whose last write is older than `runs_days`, while always keeping the newest `keep_last_per_task` runs per task (and the latest even if that setting is 0), any non-terminal/active run, and stale/missing paths; unknown folders are left alone, run rows stay for history and the database is vacuumed after a real prune. `akoso backup [path]` stages a consistent `VACUUM INTO` SQLite copy as `akoso.db` plus the global `config/` directory (and a small manifest) in a `.tar.gz` archive (default `<data>/backups/akoso-backup-<time>.tar.gz`). `akoso restore <file>` refuses while any `ui`/`supervisor` pid lock under the state directory or a live preview pid is running (stale pid files are cleaned), validates the extracted database, and atomically replaces the database and config directory. `akoso ui` and `akoso supervise` write `ui.pid`/`supervisor.pid` locks and remove them on clean exit; the supervisor prunes once on its first pass and daily after that, logging structured counts and continuing if a prune fails.
- Goals (T21): `goals` holds the mission (a project-less goal, one per workspace) and project goals hanging under it or a parent goal of the same project; issues carry `goal_id`. Progress is done/total linked issues (cancelled issues excluded) aggregated over each goal's subtree, and the tree/detail views filter to visible projects (the mission stays visible, but hidden project goals return 404). `akoso goal new|list|show|link`, `/api/goals` plus issue create/patch `goalId`, and the `/goals` page (tree, progress, inline status edit and create dialog) expose them; the issue sheet has a goal picker. Every brief has a `Why this matters` section with the mission → project goal → issue chain (mission alone or a "no goal linked" note when unset) and goal body snippets.
- Lead agent and plans (T22): a `lead` agent role is part of the default team (`akoso init` writes `.akoso/agents/lead.md`, config `agents.lead` is the fallback, and the lead is read-only in the main checkout). `akoso plan <goal>` and `POST /api/goals/:id/plan` run the lead with `leadPrompt` (from `pipeline/prompts.ts`) and turn its JSON plan into `backlog` issues labeled `draft`, linked to the goal, with suggested assignees and blockers (task titles, `#index` or existing issue keys). Planning records one pending approval of kind `plan` in the existing `approvals` table (`subject: goal:<id>`, payload with issue ids/keys); `POST /api/goals/:id/approve` and the goal page's "Approve plan" button move those drafts to `todo`, drop the `draft` label and mark the approval `approved`/`decided_by`. Project goals need `edit_issue` + `run` to plan/approve, the mission is admin-only, hidden projects return 404, and the mock runner replies with a deterministic JSON plan when running as `lead` (or with `AKOSO_MOCK_PLAN=1`).
- Heartbeats (T23): a named agent file can add `heartbeat: N` (whole minutes between periodic wakes; 0/off disables) and `wake_on: [assigned, commented, approved]` (inline or block list) to its frontmatter; schema v10 stores `heartbeat_min`, `wake_triggers` and per-agent wake markers (`last_heartbeat_at`, `last_wake_at`, `last_comment_id`, `last_approval_id`, `last_assigned_ids`) on `agents`, and `runs.kind` (`task` default, `heartbeat` for heartbeat runs) plus `runs.agent`. Heartbeat runs have an empty task, agent set to the named agent, artifacts under `<project runs root>/heartbeats/<agent>/<run id>` (`heartbeat.md` holds the prompt), run in the main checkout, and cost/events are recorded like task runs. The scheduler fires due periodic/`assigned`/`commented`/`approved` wakes at most one at a time per agent across projects, skips paused agents and (through the `overBudget` hook reserved for T25) over-budget agents, caps starts per tick (`heartbeatsPerTick`, default 1) and marks dead heartbeat runs failed after a restart. Wake prompts list open assigned issues (with open blockers), new comments since the last wake and recent decided approvals; agent tools work with no task for `issue new` (and `comment`/`block` accept `AKOSO_TASK=<key>` as a target), while `ask` stays task-run-only. `akoso agents show`, `/api/projects/:project/agents` and the Agents tab display heartbeat/wake settings; runs lists show heartbeat runs as `heartbeat · <agent>` without a card link. `AKOSO_MOCK`/mock runner writes the prompt to `<artifactDir>/akoso-mock/<agent>.md` without touching the checkout.
- Routines (T24): schema v11 adds `routines` (project, unique name, 5-field UTC cron, generated 64-hex webhook secret, JSON issue template, optional named assignee, enabled, `last_run_at`, attribution/timestamps). `parseCron`/`cronMatches`/`nextCronTime` in `packages/shared/src/cron.ts` validate numeric UTC minute/hour/day-of-month/month/day-of-week fields (`*`, lists, ranges, steps `*/n`, `a/n`, `a-b/n`, Sunday 0/7; day fields follow the standard OR rule when both are restricted). A trigger renders `{{date}}` (UTC YYYY-MM-DD) and `{{payload.path}}` (missing -> empty) into title/body/labels/acceptance, creates a todo issue with source `routine` / sourceRef `routine:<id>` and the routine assignee, records `routine.triggered` activity and bumps `last_run_at`. The scheduler fires enabled matching crons at most once per minute, logs/records `routine.failed` and continues on bad crons; created routine issues wake their assigned agent once on the next tick as an `assigned` wake even without `wake_on` triggers. Webhook `POST /hooks/routines/:id` bypasses user auth and verifies `X-Akoso-Signature: sha256=<HMAC-SHA256 hex of raw body>` (also `X-Hub-Signature-256`/bare hex) in constant time before parsing JSON payload; unknown/disabled routines return 404, bad signatures 401. CLI `akoso routine new|list|show|edit|enable|disable|remove|trigger`, API `/api/projects/:project/routines` CRUD + trigger (plus `GET /api/routines`), and the `/routines` page (filter, create/edit dialog, enable toggle, manual trigger, webhook URL/secret copy) expose them; list/get need project view, mutations need `edit_issue`, hidden projects return 404.
- Budgets (T25): schema v12 adds `budgets` (scope `agent`|`project`|`portfolio`, target, `monthly_cap_usd`, enabled, per-period `warned_period`/`exceeded_period` markers, attribution/timestamps; unique scope+target). Spend is the UTC month's `costs` rows: project by project, agent by the named agent across all projects, portfolio across all projects (key `default` is the scheduler-wired portfolio until T33). `newBudgetService` reports status (spend, cap, percent, state `ok`/`warning`/`exceeded`/`overridden`), evaluates enabled caps at most once per period for the 80% warning (`budget.warning` activity + `budget.warning` bus event) and 100% notice (`budget.exceeded` activity + event), checks `isOverBudget(scope, target)`, and requests overrides as pending approvals of kind `budget` with payload `{budgetId, budgetScope, budgetTarget, period}` (subject `budget:<scope>:<target>`); an `approved` approval for the current period unblocks the cap, a pending one does not. The scheduler evaluates caps every tick, skips starting task/verify/merge/answer/requeue/routine/heartbeat lanes when the project or default portfolio is at 100%, skips builders/assignees/routines/heartbeats for an over-budget named agent, and leaves running lanes to finish; raising the cap or an approved override resumes work. Diagnosis adds kind `budget` problems at 80% (`warning`, action `raise-cap`) and 100% (`exceeded`, actions `raise-cap` and `override-once`, primary `raise-cap`), with budget details on the problem (`budget` metadata, stable ids `project:__budget__`, `project:__budget_agent__:<agent>`, `project:__budget_portfolio__`) and none when overridden; the problems API hides agent/portfolio budget problems from non-admins, project budget actions need project `settings` (owner/admin), agent/portfolio management is instance-admin only, and hidden projects return 404. API `/api/budgets` (list visible statuses, `?project=`, POST upsert 201/200, PATCH, DELETE, POST `:id/override`), `POST /api/problems/:id/action` `raise-cap` (`amount`/`monthlyCapUsd`) and `override-once` (returns the pending approval), CLI `akoso budget set|list|remove`, and the Costs page budget bars (spend/cap, percent bar, state, period, tokens, edit/remove/add dialog by permission) plus inbox actions (raise-cap amount box, override-once toast) expose them.
- Approvals (T26): the existing v1 `approvals` table is reused without a schema change (statuses `pending`, `approved`, `rejected`, `revision`); kinds are `plan`, `agent`, `merge` and `budget`. `newApprovalDecisionService` validates pending decisions, stores `decided_by`/`decided_at`/note, records `approval.decided` activity and bus events, dispatches per kind (plan approve moves drafts to todo via the shared plan helper, agent approve writes `.akoso/agents/<name>.md` and syncs the agents table, merge approve runs `mergeTask` while reject/revise marks the run `needs-human`/blocks the issue and posts the note, budget approve unblocks the period through the budget service), and wakes the requester agent through the T23 heartbeat scan (direct requesters hear decisions even without `wake_on`; the prompt includes the note). With `limits.auto_merge` off (or `--no-merge`), a passed run creates one pending merge approval (`subject: issue:<key>`, payload with `runId`, `issueKey`, `requesterAgent`); the scheduler skips passed runs with a pending merge approval and direct merges settle the approval. Lead plans may propose new agents as pending `agent` approvals (prompt/schema, optional `AKOSO_MOCK_AGENTS=1` mock reply). CLI `akoso approvals [--all] [--json]` and `akoso approve|reject|revise <id> [--note] [--json]`, API `GET /api/approvals` (pending or `status=all`, project/kind filters, visible projects; global admin-only), `GET /api/approvals/:id`, `POST /api/approvals/:id/decide` (+ `approve`/`reject`/`revise` aliases), and the Inbox Approvals section with pending-count badges in the sidebar/top bar expose them; project decisions need `approve` (viewers read-only), hidden projects 404, global approvals admin-only, and `decided_by` plus `approval.decided` activity record the actor.
- Execution policy and agent controls (T27): `.akoso/config.json` carries `policy: { "<label>": ["<stage agent>", ...] }` (schema unchanged; settings API exposes/patch-validates it). For an issue whose labels match policy entries, verification runs the named agents in order after the builder (labels sorted, stages deduplicated; `verify.md` for `verifier`, `verify-<slug>.md` for other stages; `AKOSO_STAGE`, `AKOSO_POLICY_LABEL` and `AKOSO_VERIFY_FILE` are set) and the first FAIL drives the existing fixing/needs-human flow; an empty list (`"docs": []`) skips verification with a synthetic PASS verify.md; no matching label keeps the default verifier; a missing stage agent fails clearly. Paused named agents are skipped by the scheduler for assigned builders/fixing/requeues/questions/routines/heartbeats (heartbeats keep the existing skip) while running work finishes. `pauseAgent`/`resumeAgent`, `reassignAgent` (moves open assigned issues to another existing agent) and `terminateAgent` (kills live task/heartbeat run pid trees, marks runs stopped, releases locks and returns interrupted cards to To do, pauses the agent) record activity and bus events; CLI `akoso agents pause|resume|reassign|terminate`, API `POST /api/projects/:project/agents/:name/pause|resume|reassign|terminate` (settings-only, hidden projects 404), and the Agents tab controls expose them.
- Config history (T28): schema v13 adds `config_history` (id, loose project name or NULL for global settings, target `config`|`agent`|`settings`, path, full `snapshot` after the write, optional `previous`, unified `diff`, `who`, `action`, `message`, `created_at`; indexed by project/created time; renamed with the project). Every config writer accepts a `ConfigHistorySink` via write options, and production callers pass the DB-backed service with attribution: `init`, `setConfigKey` (also records the matching agent file when the key updates one), `updateAgents`, default/approved agent file writes, `renameProject`, `akoso start|pause`, and the web project settings PATCH (who = signed-in user's name/email; CLI = `cli`; approval-created agents resolve the decider's label or `cli`). `GET /api/config/history?project=&target=&limit=` lists newest first; project history needs `settings`, unfiltered lists only show projects where the user has `settings` (global entries admin-only), hidden projects return 404; `GET /api/config/history/:id` and `POST /api/config/history/:id/rollback` enforce the same rules (global admin-only). Rollback validates and restores the exact snapshot through the normal config/settings writer (rewriting config/agent files, syncing the agents table, or saving settings.json) and records a new entry attributed to the actor with a diff from the current content. CLI `akoso config history [-p project] [--json]` and `akoso config rollback <id> [--json]` expose it, and the Settings page has a History tab with signed diff lines (+ green / - red), attribution, and a confirmed Roll back action.

- Session resume across heartbeats, replies and fix rounds (T30): schema v14 adds `agent_sessions` (unique per project + agent + issue key; `issue_key` is `''` for agent-wide heartbeat sessions, status `usable`|`failed`, runner/model/session id and `updated_at`/`last_used_at`), with SQL in `repositories/agent-session.ts` and freshness logic in `services/agent-session.ts`. `limits.session_max_age_min` (default 1440 = 24 hours; 0 or less always starts fresh) decides freshness against updated_at/last_used_at; runner or model changes also start fresh. Heartbeats resume the agent-wide session when the runner declares `capabilities.resume`, T18 replies and builder resume/fix rounds resume the agent+issue session (with run data `builder_session` as a compatibility fallback only when no stored row exists), while verifier/researcher sessions are stored but not resumed. A resumed failure (non-zero/result error, except stopped/aborted) marks the row failed and retries fresh once in the same run/worktree; the new session replaces the old row, and a failed row is cleared on the next attempt. Project deletion/rename cascades the table; the server settings API exposes the new limit.

- Skills manager (T31): the shared library lives at `<config>/skills/<name>/SKILL.md` (`akoso skills add <path|git url> [--name N] [--force]`, `remove <name>`, `list [-p project] [--json]`) and each repo can keep `.akoso/skills/<name>/SKILL.md`; repo skills override shared skills of the same name when resolved, while `list`/`GET /api/skills` show both with their source and referencing agents. Adapters declare an optional `skillsDir` (Claude `.claude/skills`, OpenCode `.opencode/skills`, Codex `.codex/skills`, Gemini `.gemini/skills`, Cursor `.cursor/skills`, mock `.claude/skills`; process/HTTP none). Before an agent session (pipeline builder/verifier/policy stages, heartbeat, plan and chat), an agent's `skills[]` are copied into `<cwd>/<skillsDir>/<skill>/` with pre-existing targets backed up, temporarily excluded from git via `.git/info/exclude`, and restored/removed in a `finally` so worktrees stay clean after the run. The dashboard has a read-only `/skills` page grouped by shared library and project.

- Users and access (T9b): the old shared token only works until the admin exists; after `/setup` people sign in with email and password (session cookie `akoso_session`) or an API key. Loopback keeps the local bypass by default, while non-loopback first-run setup needs the one-time code printed by `akoso ui`. Projects belong to a workspace and have per-project roles (`owner`, `member`, `viewer`; instance `admin` sees all); a project a user cannot see returns 404. Invites (7 days) and password resets (1 hour) are one-time links, and email is logged by default. The dashboard has `/login`, `/setup`, `/invite/:token`, `/reset/:token`, a Members tab, and admin-only Users/Invites/API keys in Settings. Hosted plans are only a design note for now: see [CLOUD.md](CLOUD.md).

## Order

See Phase 0 in [ROADMAP.md](ROADMAP.md).

## Parity at cutover (T15)

Walked through every aroom web route (`web/src/main.tsx` and the overlays in
`web/src/components/`) and every handler in `agentroom/ui.py` against Akoso's
`apps/web/src/main.tsx` and `apps/server/src/api/*`. Nothing from aroom's dashboard
is missing at cutover; the differences below are deliberate extensions or different
shapes for the same function.

### Pages and dialogs

| aroom | Akoso | Notes |
| --- | --- | --- |
| `/` Overview (needs-you, timing tower, external sessions) | `/overview` Overview + `/` Board | Board is an extension; `/overview` has needs-you, running now, external sessions |
| `/inbox` Needs you, kind/project filters, Fix dialog | `/inbox` Needs you, project filters, problem detail sheet | Same diagnosis and action set (retry/resume/merge/unblock/fix/stop/answer/...) |
| `/activity` Activity feed | `/activity` Activity feed | Akoso builds the feed from run rows and updates over `/api/changes` |
| `/projects` Projects + Add project dialog | `/projects` Projects | Adding/tracking a repo is via `akoso init` / `akoso add` / `akoso track` (CLI) rather than an HTTP route |
| `/projects/$name?tab=overview` + Run next/Start loop/Stop header | `/projects/$name` Overview; autopilot in Settings or `akoso start/pause`; task actions in card sheet | Same operations; one-project-at-a-time autopilot replaces the loop buttons |
| `?tab=tasks` task lists (In progress/Needs you/Ready to merge/To do/Done) | Project board (`/?project=name`) + project counts | Board columns cover the same states and add drag/reorder |
| `?tab=git` (push now, worktrees, branches) | Project Git tab + `/git` | Same git facts/inventory; push retry is a problem action |
| `?tab=preview` (links, start/stop/restart, console + highlights) | Preview card on project Overview | Same log tail, highlights, open link and start/stop/restart controls |
| `?tab=chat` | Project Chat tab | In-process chat, transcript, reset (DELETE) and session status |
| Run sheet (`?run=project/task`) | Card sheet Latest run + live events + verifier markdown, `/projects/$name?tab=runs` | Includes plan, checks, diff/verify/brief via `/api/runs/:id/files` |
| Run detail / session / resume / models dialogs | Problem detail sheet, session detail, card sheet resume form, Settings Agents/Fallbacks | Model list now served by `/api/models`; Settings edits runner/model/free-text |
| Conflict resolver overlay | `/projects/$name/issues/:key/conflicts` | Start, ours/theirs/content resolve, abort, finish & merge/verify |
| Login page, token cookie, `?token=` links | `/login`, `/setup`, `/invite/:token`, `/reset/:token` | Better-auth users/passwords/API keys; legacy token still works before setup |

### Endpoints

| aroom endpoint | Akoso equivalent | Notes |
| --- | --- | --- |
| `GET /api/health` | `GET /api/health` | |
| `GET /api/state` | `GET /api/projects`, `/api/issues`, `/api/runs`, `/api/problems`, `/api/sessions`, `/api/activity`, `/api/projects/:p/preview`, `/api/projects/:p/chat` + `GET /api/changes` | Split resources plus server-sent change feed |
| `GET /api/git?project=` | `GET /api/git?project=` | Same repo/branch/worktree inventory |
| `GET /api/activity?project=&limit=` | `GET /api/activity?project=&limit=` | |
| `GET /api/problem?project=&task=&kind=` | `GET /api/problems?project=` and `GET /api/problems/:id` | Problem id is `project:task` |
| `GET /api/conflict?project=&task=` | `GET /api/projects/:p/issues/:key/conflicts` | |
| `GET /api/conflict/file?project=&task=&path=` | `GET /api/projects/:p/issues/:key/conflicts/files/:path` | |
| `GET /api/models` | `GET /api/models` | Restored in T15 from runner `listModels()` |
| `GET /api/session?id=` | `GET /api/sessions/:id` | |
| `GET /api/preview/log?project=&lines=` | `GET /api/projects/:p/preview?lines=` | Includes status + log tail + highlights |
| `GET /api/chat?project=` | `GET /api/projects/:p/chat` | |
| `GET /api/run?project=&task=` | `GET /api/runs?project=&task=` + `GET /api/runs/:id` + `/events` + `/files/:name` | |
| `POST /login`, `POST /logout` | Better-auth `/api/auth/*` + `POST /api/logout`, `/api/auth/setup` | Legacy form/token compatibility before setup |
| `POST /api/run` | `POST /api/projects/:p/issues/:key/run` (`run`/`resume`) + `PATCH /api/projects/:p/settings` autopilot or `akoso start` | Loop/autopilot is a project setting, not a detached process |
| `POST /api/fix` | `POST /api/problems/:id/action` (+ conflict routes for `resolve`, issue routes for `unblock`) | Action names align (`resume`, `reverify`, `agent-fix`, `answer`, `retry-merge`, `mark-merged`, `run-fresh`, `clean`, `stash`, `commit-base`, `push`, `stop`, `unblock`) |
| `POST /api/conflict` | `POST .../conflicts/start`, `/finish` `{next}`, `/abort`; `PUT .../files/:path` | Resolve mode/content |
| `POST /api/stop` | `POST /api/problems/:id/action` `{action:"stop"}` per task + `PATCH /api/projects/:p/settings {limits:{autopilot:false}}` or `akoso pause` | Project autopilot off stops its scheduler |
| `POST /api/verify` | `POST /api/projects/:p/issues/:key/run` `{action:"verify"}` (or problem `reverify`) | |
| `POST /api/resume` | `POST /api/projects/:p/issues/:key/run` `{action:"resume",note}` (or problem `resume`/`agent-fix`/`answer`) | |
| `POST /api/merge` | `POST /api/projects/:p/issues/:key/run` `{action:"merge"}` or problem `merge`/`retry-merge` | |
| `POST /api/adopt` | `POST /api/problems/:id/action` `{action:"mark-merged"}` | |
| `POST /api/clean` | `POST /api/projects/:p/issues/:key/run` `{action:"clean"}` or problem `clean` | |
| `POST /api/unblock` | `POST /api/projects/:p/issues/:key/unblock` (or problem `unblock`) | Clears `blocked_reason`/`blocked_at` |
| `POST /api/preview` | `POST /api/projects/:p/preview` `{action:"start"|"stop"|"restart"}` | |
| `POST /api/chat` | `POST /api/projects/:p/chat`; `DELETE` starts a new session | |
| `POST /api/project/config` | `PATCH /api/projects/:p/settings` | Agents, autopilot, auto-merge, fallbacks |
| `POST /api/projects` | `akoso init <path>` / `akoso add <path>` | CLI registration (writes `.akoso/config.json` and claims workspace/owner) |
| `POST /api/track` | `akoso track <path>` | CLI read-only registration |
