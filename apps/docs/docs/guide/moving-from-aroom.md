---
title: Moving from aroom
---

Akoso replaces Agent Room (aroom). Both can run on the same machine at the same time, so you can switch one project at a time and roll back.

| | aroom | Akoso |
| --- | --- | --- |
| Dashboard | port 4400 | port 4500 |
| Branches | `agent/<task>` | `akoso/<task>` |
| Config in repo | `.agent/config.json` | `.akoso/config.json` (reads `.agent/` as a fallback) |
| Data | aroom's folders | `~/.local/share/akoso` |

## In short

1. Install Akoso next to aroom.
2. `akoso import aroom`: copies aroom's registry, tasks, blocked states and last runs. It never writes to aroom and is safe to run again.
3. For one project: stop aroom's loop for it, check the Akoso board matches, then `akoso start <project>`.
4. Repeat per project. Only one tool should schedule a given project at a time.
5. When everything runs on Akoso, retire aroom.


## Stop aroom for a project

Stop work for one project (safe while aroom's supervisor is running, but stop the
supervisor too so it does not restart the loop):

```bash
aroom stop <project>
aroom supervise --stop    # detached supervisor started by `aroom supervise --detach`
```

Then stop the installed services for the OS:

**Linux (systemd user units)**

```bash
systemctl --user stop agent-room-supervisor.service agent-room-ui.service
# keep them from returning after reboot while cut over:
systemctl --user disable agent-room-supervisor.service agent-room-ui.service
# rollback: systemctl --user enable --now agent-room-ui.service agent-room-supervisor.service
```

**macOS (launchd agents)**

```bash
launchctl bootout gui/$(id -u)/com.agentroom.supervisor
launchctl bootout gui/$(id -u)/com.agentroom.ui
# rollback: launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.agentroom.supervisor.plist
#           launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.agentroom.ui.plist
```

If they were started by hand in terminals, stop those processes and run
`aroom supervise --stop` and `aroom stop <project>` for each project.

**Windows (Task Scheduler)**

```powershell
Stop-ScheduledTask -TaskName 'Agent Room supervisor'
Stop-ScheduledTask -TaskName 'Agent Room dashboard'
Disable-ScheduledTask -TaskName 'Agent Room supervisor'
Disable-ScheduledTask -TaskName 'Agent Room dashboard'
# rollback: Enable-ScheduledTask ...; Start-ScheduledTask ...
```

Check that no aroom work is still running (`aroom status`, `git -C <repo> worktree list`)
before switching the project.

## Turn on autopilot, one project at a time

Start with a single canary project. For that project only:

```bash
# 1. aroom is stopped for this project (above)
# 2. make sure the main checkout is clean and the task file is committed
git -C <repo> status

# 3. confirm the Akoso board matches aroom's dashboard (open / done / blocked)
akoso projects
akoso issue list -p <project> --all

# 4. turn autopilot on for this project
akoso start <project>

# commit the new .akoso/config.json if `akoso start` did not
git -C <repo> add .akoso/config.json
git -C <repo> commit -m "chore: add akoso config"
```

`akoso start <project>` sets `limits.autopilot = true` in `.akoso/config.json` (it
copies the aroom `.agent/config.json` settings on first write and leaves `.agent/`
alone). Akoso's supervisor picks the project up on its next scan and starts scheduling
it. Watch the first task through the board and run history; then repeat for the next
project. Use `akoso pause <project>` to take one project off autopilot again.

Other projects can stay paused in Akoso while you finish their aroom work, or be moved
over in the same way. Once every project is on Akoso, stop aroom's remaining manual
processes and archive it when you are comfortable.

## Roll back to aroom

Rollback for one project or all of them:

1. Turn Akoso autopilot off: `akoso pause <project>` (or Settings → Autopilot off).
   Let an active run finish or stop it from the board/Inbox (Stop). If you want the
   whole Akoso scheduler down, stop `akoso-supervisor.service`
   (`launchctl bootout gui/$(id -u)/com.akoso.supervisor`, `Stop-ScheduledTask -TaskName
   'Akoso supervisor'`); leaving the Akoso UI running is harmless.
2. Restart aroom's services and loop:
   - Linux: `systemctl --user enable --now agent-room-ui.service agent-room-supervisor.service`
   - macOS: `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.agentroom.{ui,supervisor}.plist`
   - Windows: `Enable-ScheduledTask` and `Start-ScheduledTask` for `'Agent Room dashboard'`
     and `'Agent Room supervisor'`, or `aroom supervise --detach`.
   - Or run `aroom run <project> --loop --forever --auto-merge`.
3. aroom's registry, `.agent/config.json`, `.agent/blocked.json` and `.agent/runs/`
   were never modified by the import. Any Akoso board edits or issue imports live only
   in Akoso's database; aroom continues from its own files. If Akoso merged work or
   ticked boxes in the task file while you were trying it, those commits/ticks are in
   the repository and aroom will see them normally; nothing else needs undoing. Akoso
   worktrees (`akoso/<task>` branches) can be left alone or removed with `akoso clean
   <task>`.

## Retire aroom

Once every project has run end to end on Akoso, mark aroom as retired in its own `README.md` (pointing at Akoso) and keep its files as history. Don't delete or rewrite aroom's registry, task files or run history.
