---
title: Install
sidebar_position: 1
---

Akoso is one executable. It runs on macOS, Linux and Windows.

## What you need

- **git** (worktree support; any recent version)
- **bash** (on Windows, Git Bash is enough)
- At least one **agent CLI** that you are already signed in to: `claude`, `opencode`, `codex`, `gemini` or `cursor-agent`

## Install the binary

**macOS and Linux**

```bash
curl -fsSL https://raw.githubusercontent.com/AbdRaqeeb/akoso/main/scripts/install.sh | bash
```

**Windows (PowerShell)**

```powershell
irm https://raw.githubusercontent.com/AbdRaqeeb/akoso/main/scripts/install.ps1 | iex
```

The script downloads the release for your system, checks its SHA-256 sum, and puts `akoso` in `~/.local/bin` (Windows: `%LOCALAPPDATA%\akoso\bin`). Add that folder to your `PATH` if it isn't already.

:::note Private repository
While the repository is private, the one-line installers can't download anything. Build from source instead (below), or download the release asset with `gh release download` and run the script with `AKOSO_REF` pointing at it.
:::

Add `--service` (PowerShell: `-Service`) to also install the background services: the dashboard and the supervisor start at login and come back after a crash. See [Services](../operate/runbook.md#services).

## Or build from source

```bash
git clone git@github.com:AbdRaqeeb/akoso.git
cd akoso
bun install
bun run build          # writes dist/akoso with the dashboard built in
./dist/akoso install   # puts it on PATH; add --service for the services
```

You need [Bun](https://bun.sh) to build.

## Check it works

```bash
akoso --version   # akoso 1.0.0
akoso doctor      # database, git, bash, agent CLIs, projects
```

`doctor` lists every agent CLI it can find. A runner marked missing can't be used until its CLI is installed and on `PATH`.

## Open the dashboard

```bash
akoso ui          # http://127.0.0.1:4500
```

The first visit asks you to **create the admin account** (name, email, password). On the same machine you're never asked to log in again. From other devices you sign in with that email and password. See [Users and access](users-and-access.md).

Next: [your first task](getting-started.md).
