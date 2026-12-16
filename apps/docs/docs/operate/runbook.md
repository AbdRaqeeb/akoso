---
title: Runbook
sidebar_position: 1
---

Day-to-day operation of one Akoso install.

## The two processes

| Process | Command | Does |
| --- | --- | --- |
| Dashboard | `akoso ui` | Serves the web app and API on port 4500. |
| Supervisor | `akoso supervise` | Schedules work for projects with autopilot on, fires routines and heartbeats, recovers after crashes, prunes daily. |

Runs started by hand (`akoso run`, or **Run** on a card) work without the supervisor. Autopilot, routines and heartbeats need it.

## Services

Install both as services that start at login and restart on failure:

```bash
akoso install --service                     # dashboard on 127.0.0.1
akoso install --service --listen 0.0.0.0    # reachable from your network
akoso uninstall                             # remove the launcher and services
```

| System | How | Start / stop / status |
| --- | --- | --- |
| macOS | launchd agents `com.akoso.ui`, `com.akoso.supervisor` | `launchctl kickstart -k gui/$(id -u)/com.akoso.ui` · `launchctl bootout gui/$(id -u)/com.akoso.ui` · `launchctl print gui/$(id -u)/com.akoso.ui` |
| Linux | systemd user units `akoso-ui`, `akoso-supervisor` | `systemctl --user restart akoso-ui` · `stop` · `status` |
| Windows | Task Scheduler tasks *Akoso dashboard*, *Akoso supervisor* | `Start-ScheduledTask "Akoso dashboard"` · `Stop-ScheduledTask` · `Get-ScheduledTask` |

On Linux, run `loginctl enable-linger $USER` once so the services keep running when you're logged out.

## Logs

| System | Where |
| --- | --- |
| macOS | `~/.local/state/akoso/ui.log`, `supervisor.log` |
| Linux | `journalctl --user -u akoso-ui -f` (and `akoso-supervisor`) |
| Windows | `%LOCALAPPDATA%\akoso\` |
| Foreground | the terminal |

Logs are JSON lines (pino). Set `AKOSO_LOG_LEVEL=debug` for more detail. Each run also writes its own `events.ndjson` in its run folder.

## Health check

```bash
akoso doctor        # database, git, bash, agent CLIs, each project's folder and config
akoso projects      # registered projects
akoso runs --all    # recent runs and their state
curl -s http://127.0.0.1:4500/api/health
```

## Backups

```bash
akoso backup                    # writes a .tar.gz under ~/.local/share/akoso/backups/
akoso backup ~/akoso-backup.tgz
```

A backup holds a consistent copy of the database and your config folder (settings, secret key, skills, templates). It doesn't hold worktrees or run folders; those can be recreated.

Restore (stop the services first; `restore` refuses while they run):

```bash
akoso restore ~/akoso-backup.tgz
```

:::warning
The backup contains `secret.key`, which decrypts your project secrets. Keep backups somewhere private.
:::

## Disk space

Run folders older than `retention.runs_days` (30) are deleted daily by the supervisor, always keeping the last 3 per task (`retention.keep_last_per_task`). To do it now, or see what would go:

```bash
akoso prune --dry-run
akoso prune
```

Worktrees of finished tasks are removed on merge. For a task you've given up on: `akoso clean <key>`.

## Upgrading

1. Stop the services (or let them be; the install script replaces the binary in place).
2. Run the install script again, or `git pull && bun run build && ./dist/akoso install --service` from source.
3. Start the services. Database migrations run on first start; they only add, never drop.
4. `akoso --version`, `akoso doctor`.

Take a backup first if you're jumping several versions.

## Moving to a new machine

1. `akoso backup` on the old machine; copy the archive.
2. Install Akoso on the new machine; `akoso restore <archive>`.
3. Clone your repos to the same paths, or update each with `akoso remove` + `akoso add <new path>`.
4. Make sure the agent CLIs are installed and signed in.
5. `akoso doctor`.

## Adding a person

```bash
akoso user add sam@example.com --name "Sam"   # send them the printed link
akoso access grant acme-shop sam@example.com member
```

See [Users and access](../guide/users-and-access.md).
