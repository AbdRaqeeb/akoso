---
slug: /
sidebar_label: What is Akoso
title: Akoso
hide_title: true
---

![Akoso](/img/akoso-logo.png#light)
![Akoso](/img/akoso-logo-dark.png#dark)

**Akoso** (Yoruba: *management, control*) runs teams of coding agents across your git repositories and shows the work on a Kanban board.

You write tasks. Akoso picks the next ready one, gives it to an agent (Claude Code, OpenCode, Codex, Gemini CLI, Cursor or your own), and takes it through a fixed pipeline:

```text
brief → research (when needed) → build → your checks → verify → fix rounds → merge gate → squash merge → push
```

Every task gets its own git worktree and `akoso/<task>` branch, so agents never touch your main checkout. When something needs a person (a failed check, a question, a merge conflict, a plan to approve) it lands in **Needs you** with a plain-language explanation and one-click fixes.

![The board](/img/screens/board.png)

## What you get

- **A board per project, and one for everything.** Backlog, To do, In progress, In review, Done and Blocked, live as agents work.
- **Your checks, not the agent's word.** A task is only *passed* after your project's own lint/typecheck/test commands and a separate verifier agent agree.
- **Autopilot.** Turn it on for a project and the supervisor keeps scheduling ready tasks within your limits.
- **Control.** Monthly budgets, approvals for plans, merges and new agents, per-label policies, and a history of every config change.
- **Goals and planning.** A mission, project goals, and a lead agent that drafts plans as issues for you to approve.
- **People.** Accounts, invites, API keys, and per-project roles (owner, member, viewer). On your own machine you're never asked to log in.
- **One binary.** The CLI, dashboard and scheduler ship as a single `akoso` executable with a SQLite database.

## Where to start

1. [Install Akoso](guide/install.md)
2. [Your first task, start to merge](guide/getting-started.md), a 15-minute tutorial
3. [Concepts](guide/concepts.md), the words used everywhere else
4. [Dashboard pages](pages/index.md), what each page is for
5. [Runbook](operate/runbook.md), for keeping it running
