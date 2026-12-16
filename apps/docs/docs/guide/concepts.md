---
title: Concepts
sidebar_position: 3
---

The words used across the dashboard, the CLI and these docs.

**Project.** One git repository registered with Akoso. Its settings live in the repo at `.akoso/config.json`, so they travel with the code. A project is *managed* (Akoso writes its config and merges into it) or *tracked* (read-only, registered with `akoso track`).

**Issue** (or task, or card). One piece of work. Each has a key such as `M1.2` (from a plan file) or `T-7` (created in Akoso), a status, priority 0–4, labels, an assignee, acceptance lines and an optional goal. Issues can *wait on* other issues; a waiting issue isn't picked until its blockers are done.

**Status.** Where an issue sits on the board:

| Column | Meaning |
| --- | --- |
| Backlog | Not ready yet. Drafts from the lead agent start here. |
| To do | Ready. The next one an agent picks is shown by `akoso issue next`. |
| In progress | Being researched, built, checked or fixed. |
| In review | Built and passed (or waiting on you): ready to merge or needs an answer. |
| Done | Merged. |
| Blocked | Stopped until a person looks at it. |

**Run.** One attempt at an issue: a worktree, a branch `akoso/<key>`, and a folder of artifacts (`brief.md`, `research.md`, check logs, `verify.md`, `diff.patch`, `events.ndjson`). An issue can have many runs; the card shows the latest.

**Pipeline.** The fixed steps of a run: brief, research, build, checks, verify, fix rounds, integration gate, merge, push. See [Tasks and runs](tasks-and-runs.md).

**Runner.** The program that does the agent work: `claude`, `opencode`, `codex`, `gemini`, `cursor`, `process` (any command), `http` (a remote endpoint) or `mock` (for trying things out). `akoso adapters` lists them.

**Role.** What an agent is used for: **builder** (writes the code), **verifier** (checks it), **researcher** (writes notes before building) and **lead** (plans, wakes on a schedule).

**Named agent.** A file `.akoso/agents/<name>.md` that gives an agent a name, role, runner, model, instructions, skills, a manager and a heartbeat. Issues can be assigned to it by name. See [Agents](agents.md).

**Skill.** A folder with a `SKILL.md` that teaches agents something (house style, a framework). Shared ones live in your config folder; per-repo ones in `.akoso/skills/`.

**Supervisor.** The background process (`akoso supervise`) that schedules work for projects with **autopilot** on, recovers after crashes, notices stalls and rotates models on quota errors.

**Goal.** Something you want done, with progress counted from linked issues. The top one is the **mission**; project goals sit under it.

**Approval.** A decision waiting for a person: a plan, a merge, a new agent, or going over a budget.

**Portfolio.** A group of projects with one mission, one budget and a combined board.

**Workspace, member, role.** Who can see what. Every project belongs to a workspace; people are members of a project as **owner**, **member** or **viewer**. Instance **admins** see everything. See [Users and access](users-and-access.md).
