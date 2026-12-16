# Roadmap

Goal: Paperclip-level control (a team of agents, native tasks, goals,
heartbeats, budgets, approvals) for **coding** work. Worktree → build →
checks → verify → merge stays the core loop.

## Decisions (2026-12-15)

1. Scope: a coding orchestrator that borrows Paperclip's control-plane features.
2. Language: TypeScript on Bun, Bun workspaces monorepo, shipped as one
   compiled executable per platform (no Node or Bun needed to run it).
3. Storage: SQLite (`bun:sqlite`), one database per install. Large run output
   stays on disk; config, agents, skills and goals stay in each repo.
4. Native issues are the source of truth; PLAN.md and GitHub sync into them.
5. The Kanban board comes right after native issues.
6. Extensible from the start: runner adapters, task source adapters and
   plugins through versioned SDKs. Core never special-cases a specific agent.
7. aroom keeps running, frozen (bug fixes only), until Akoso matches it.

Tasks use the plan format the markdown source reads: `- [ ] **ID Title** — …`
with `Accept:` lines.

## Phase 0: Foundations and port

- [x] **P0.1 Monorepo** — Bun workspaces (apps, packages, adapters, plugins), strict TypeScript, Biome, `bun run check`, single-executable build.
  - Accept: `bun run check` passes; `bun run build` produces `dist/akoso` that runs `doctor`.
- [x] **P0.2 SQLite store** — `packages/db`: WAL, busy timeout, numbered migrations under BEGIN IMMEDIATE, schema v1 (projects, issues, deps, labels, comments, runs, costs, activity, approvals), refuses newer schemas.
  - Accept: concurrent creation and concurrent writers from several processes never fail; tests cover migrations from empty.
- [x] **P0.3 Adapter and plugin SDKs** — CLI and custom runners, task sources, plugins with events; Registry and EventBus in core; mock runner.
  - Accept: a plugin loaded from a file path registers a source and receives events; a failing handler never stops the others.
- [x] **P0.4 Process helpers** — `packages/shared/process.ts`: spawn through login bash (Git Bash on Windows), env script, timeout, kill process tree, UTF-8 output, process titles.
  - Accept: kill-tree test leaves no children on macOS and Linux; Windows path covered in CI.
- [x] **P0.5 Config and registry** — `packages/config`: projects in the DB, `.akoso/config.json` per repo, detection for `akoso init`, import of aroom's `.agent/config.json`.
  - Accept: `akoso init` on an aroom-managed repo produces an equivalent config.
- [x] **P0.6 Git** — `packages/git`: worktrees, branches, squash merge with reset on conflict, push fast-forward only, inventory.
  - Accept: tests on temp repos for merge, conflict reset, and refusing a forced push.
- [x] **P0.7 Native issues** — issue repository in core: create, edit, status, priority, assignee, parent, blocked-by, labels, comments; checkout lock so one run owns an issue; `akoso issue new|list|edit|close`.
  - Accept: next issue skips open blockers; two schedulers never claim the same issue.
- [x] **P0.8 Task sources** — `adapters/sources/markdown`, `files`, `github` sync into issues; completion written back.
  - Accept: aroom's PLAN.md formats parse the same; a merge ticks the box.
- [x] **P0.9 Server and board** — `apps/server` (Hono) with the issues API; `apps/web` copied from aroom plus a Kanban board per project and across projects (backlog, todo, in progress, in review, done, blocked), drag to change status, create from phone, card detail with thread.
  - Accept: works at 390px; cards move when status changes without a reload; deep link `?project=x&issue=y`.
- [x] **P0.10 Runner host and adapters** — CLI runner host in core; `adapters/runners/claude` and `opencode` ported, with usage recorded in `costs`.
  - Accept: a real Claude Code run streams tool calls into the run's events and records its cost.
  - Done: parsers and host tested against recorded stream shapes and a fake CLI. Still to do by hand once: `akoso agent claude "…" --model haiku --cwd <scratch dir>`.
- [x] **P0.11 Pipeline** — brief → research → build → checks → verify → fix loop → integration gate → merge → push; run state in the DB; artifacts on disk.
  - Accept: `akoso run --mock` takes a task from todo to done on a temp repo, and the card moves across the board.
- [x] **P0.12 Scheduler and supervisor** — builder and verifier pools, merge queue, reboot recovery, stall detection, model rotation (everything in PORTING.md "Behaviour that must survive").
  - Accept: kill the scheduler mid-build and mid-merge; after restart both recover.
- [x] **P0.13 Dashboard parity** — every aroom page and API endpoint: overview, needs you with diagnosis and fixes, conflict resolver, activity, git, preview, chat, token auth.
  - Accept: side by side with aroom on a test repo, the same problems show with the same fixes.
- [x] **P0.14 Install and services** — release executables for linux-x64/arm64, darwin-arm64/x64, windows-x64; install.sh and install.ps1; systemd, launchd, Task Scheduler.
- [x] **P0.15 Users and access** — better-auth on the same SQLite file; email and password login, workspaces, per-project roles (owner, member, viewer), invites and API keys from the CLI; local by default, with room for a hosted version later.
  - Accept: fresh VPS install with one command; services survive a reboot. Then switch the projects over and archive aroom.

## Phase 1: Team

- [ ] **P1.1 Named agents** — `.akoso/agents/<name>.md` (role, runner, model, instructions, skills, manager); builder, verifier, researcher become the default team.
- [ ] **P1.2 Agent tools** — `akoso agent issue new|comment|block|ask` from inside a run, plus an MCP server with the same tools.
- [ ] **P1.3 Comment threads that resume runs** — an agent question pauses the run; your reply resumes it in the same worktree.
- [ ] **P1.4 Cost views** — costs per agent, issue, project and month.
- [ ] **P1.5 Retention, prune, backup** — `akoso prune`, `akoso backup`.

## Phase 2: Autonomy

- [ ] **P2.1 Goals** — mission → project goal → issue; goal chain in every brief.
- [ ] **P2.2 Lead agent** — breaks a goal into draft issues (approval needed) and assigns them.
- [ ] **P2.3 Heartbeats** — wake agents on schedule, assignment, comment, approval.
- [ ] **P2.4 Routines** — cron and webhook triggers that create an issue and wake its agent.

## Phase 3: Control

- [ ] **P3.1 Budgets** — monthly caps per agent, project, portfolio; warn at 80%, pause at 100%.
- [ ] **P3.2 Approvals** — plan, new agent, merge, budget override; approve, reject, or ask for revision.
- [ ] **P3.3 Execution policy** — review stages per label; pause, resume, reassign, terminate agents.
- [ ] **P3.4 Config history** — every config change snapshotted, with rollback.

## Phase 4: Runtimes

- [ ] **P4.1 More runners** — Codex, Gemini CLI, Cursor agent, process, HTTP.
- [ ] **P4.2 Session resume** across heartbeats where the CLI supports it.
- [ ] **P4.3 Skills manager** — shared SKILL.md library synced per agent.
- [ ] **P4.4 Secrets** — encrypted per-project secrets injected at spawn.

## Phase 5: Organization

- [ ] **P5.1 Portfolios** — projects grouped under one mission, budget and org chart.
- [ ] **P5.2 UI** — org chart, goals, costs, approvals, routines, Cmd-K search (SQLite FTS5).
- [ ] **P5.3 Templates** — export and import a team (agents, skills, routines) without secrets.
- [ ] **P5.4 Multi-user** — moved to P0.15.

## Phase 6: Ecosystem

- [ ] **P6.1 Plugin UI and routes** — plugin API v2: dashboard panels and HTTP routes.
- [ ] **P6.2 MCP per agent** — configure MCP servers per agent.
- [ ] **P6.3 OpenTelemetry** — opt-in export.

## Not doing

A Node server, sandbox providers, a large connector catalog, telemetry on by
default, non-coding "company" agents.

## Later, not now

A hosted (cloud) version, and Postgres with it. Akoso starts local. P0.15 leaves
room for it (workspaces, a base URL, email behind an interface, SQL only in
repositories); see `docs/CLOUD.md` once T9b writes it.
