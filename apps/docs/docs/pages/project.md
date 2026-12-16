---
title: A project
---

`/projects/<name>` is everything about one project. **Open board** shows its board. The tabs:

## Overview

![Project overview](/img/screens/project-overview.png)

- Task counts per column.
- **Preview**: run the app from the main checkout and open it here. Set `preview.command` and `preview.port` in `.akoso/config.json` (`akoso init` fills them for common setups).
- **Needs you** (including waiting agent questions you can answer inline) and **Running now**, for this project only.
- **Other agent sessions** running in this repo outside Akoso.
- Plugin panels.

## Chat

![Project chat](/img/screens/project-chat.png)

Ask questions about the project. The chat agent runs in the main checkout with read-only instructions (unless you tell it otherwise): it can read files, search and run read-only commands. **New chat** starts over. Cmd/Ctrl+Enter sends.

## Runs

Every run for the project, newest first: its state (*Merged*, *Ready to merge*, *Waiting for a reply*, …), task, cost and when. The total spent is at the top. Click one to open its card.

## Git

![Git tab](/img/screens/project-git.png)

The main branch and whether it's clean, its latest commit, all branches (including `akoso/<task>` branches) and all worktrees.

## Agents

![Agents tab](/img/screens/project-agents.png)

Every agent for the project: role, runner and model, manager, timeout, heartbeat, wake triggers, MCP servers, skills, source file and instructions. Owners can:

- **Pause**: the scheduler skips it; running work finishes.
- **Reassign**: move its open issues to another agent.
- **Terminate**: stop its running work, return those cards to To do, and pause it.

## Members

![Members tab](/img/screens/project-members.png)

Who can see this project and their role: **owner**, **member** or **viewer**. Owners change roles, remove people, and add people by the email they signed up with. To invite someone new, an admin uses [Settings → Users](settings.md#install) or `akoso user add`. See [Users and access](../guide/users-and-access.md).

## Settings

The **Settings** tab opens this project's section of the [Settings page](settings.md#project) (owners only):

- **Agents and autopilot**: runner and model per role, and **Autopilot**. Saving writes `.akoso/config.json` in the repo. Other keys (auto-merge, fix rounds, checks, push…) are set with `akoso config <project> <key> <value>` or by editing the file; see [Configuration](../operate/configuration.md).
- **Fallbacks**: models to rotate to on quota errors.
- **Secrets**: per-project secrets (API tokens for MCP servers, say). Values are encrypted, given to agents as environment variables at start, and hidden in logs. Only names are shown; a saved value can't be read back. CLI: `printf %s "$TOKEN" | akoso secret set GITHUB_TOKEN -p acme-shop`.
- **History**: every change to the project config, with who made it and a diff. **Roll back** restores a file to that snapshot (the current content is kept as a new history entry).
