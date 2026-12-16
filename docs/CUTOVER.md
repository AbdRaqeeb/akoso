# Cutover from Agent Room (aroom)

## Cutover status (Release 1.0.0)

The code, docs and release tooling for Akoso 1.0 are in place. **Cutover is
not yet declared complete**: the following are verified in CI/tests versus
still needing a person.

Verified in this repo / CI configuration:

- `bun run check` (Biome lint, TypeScript, `bun test`) is green locally in this
  working tree and is wired for Linux, macOS and Windows in
  `.github/workflows/ci.yml`.
- `bun run build:web` and `bun run build` produce `dist/akoso` (with the
  dashboard embedded) plus `dist/web`; the compiled binary reports
  `akoso 1.0.0` and `akoso doctor` passes with a temporary `AKOSO_DB`.
- `.github/workflows/release.yml` is configured for tags `v*` with the five
  release assets expected by `scripts/install.sh` and `scripts/install.ps1`
  (`akoso-linux-x64`, `akoso-linux-arm64`, `akoso-darwin-x64`,
  `akoso-darwin-arm64`, `akoso-windows-x64.exe`, plus `SHA256SUMS.txt`).
- `akoso import aroom` is idempotent and never writes aroom files (covered by
  tests).

Remaining manual verification before aroom is retired (do not mark cutover
done or edit aroom's README until all are checked):

1. Push the Release 1.0 commit and wait for `CI` green on Linux, macOS and
   Windows.
2. Tag `v1.0.0` and confirm the `Release` workflow publishes the five assets
   and checksums, then download at least the Linux/macOS/Windows x64 assets.
3. Install on a clean machine using `scripts/install.sh` (Linux/macOS) and
   `scripts/install.ps1` (Windows); confirm `akoso --version` prints
   `akoso 1.0.0`, `akoso doctor` is healthy, `akoso ui` serves the embedded
   dashboard, and the services return after a reboot (`--service` / `-Service`).
4. Run one real project end to end with autopilot (`akoso start <project>`,
   `akoso supervise` or the service) through a real agent CLI and merge.
5. Follow the switch-over steps 1–5 below for the remaining real projects.
6. Only after steps 1–5 pass, retire aroom (section 6): mark it retired in
   aroom's own README, the only edit ever made to aroom.

aroom and Akoso can run on the same machine on the same day. The dashboard ports
differ (aroom `4400`, Akoso `4500`), Akoso keeps its worktrees and run artifacts in
its own data folder, and Akoso uses the `akoso/<task>` branch prefix while aroom uses
`agent/<task>`. Only one tool should be scheduling work for a given project at a
time.

## 1. Install Akoso next to aroom

Install Akoso and its services without touching aroom. On a fresh machine use
the release scripts (they download the matching `akoso-<os>` release asset and
run `akoso install`):

```bash
curl -fsSL https://raw.githubusercontent.com/AbdRaqeeb/akoso/main/scripts/install.sh | bash -s -- --service
akoso doctor
akoso ui
```

On Windows: `install.ps1` with `-Service` (or reproduce the commands):
`irm https://raw.githubusercontent.com/AbdRaqeeb/akoso/main/scripts/install.ps1 | iex`.
If Akoso is already built or installed, `akoso install --service` does the same
service setup.

The Akoso dashboard is at `http://127.0.0.1:4500`; aroom stays at
`http://127.0.0.1:4400`. Finish Akoso's first-run `/setup` (or use `akoso user` /
API keys) before sharing the dashboard.

Both tools can read the same repositories. While a project is still owned by aroom,
leave Akoso autopilot **off** for it: aroom's supervisor can keep its own loop running,
and having both run tasks would have two agents writing the same branch.

## 2. Import aroom's state (read-only)

```bash
akoso import aroom
# or: akoso import aroom --from /path/to/agent-room/registry.json
# or: akoso import aroom --from /path/to/agent-room
```

By default it reads aroom's registry at `$XDG_CONFIG_HOME/agent-room/registry.json`
(`~/.config/agent-room/registry.json` on Linux and macOS). For each registered repo it
reads `.agent/config.json`, the task source (`docs/PLAN.md`, a task folder, or GitHub),
`.agent/blocked.json`, and every `.agent/runs/*/run.json` last run. It:

- registers each project in Akoso (the repo path is kept; if an admin exists, the
  project is placed in the admin's workspace with the admin as owner);
- imports the task file into issues with the same open, done, cancelled and blocked
  states the aroom dashboard shows, including `blocked.json` reasons and timestamps;
- imports each task's last aroom run as history: state, step, verdict, error, checks,
  cost, and cost row; aroom worktrees and artifact folders are recorded only as
  metadata, so Akoso actions never touch aroom's files;
- **never writes** aroom's registry, `.agent/config.json`, `.agent/blocked.json`, task
  files, or `.agent/runs/`.

It is safe to run again: projects are registered idempotently, existing issues are
updated only when the task source changed (board moves are preserved by the sync rules),
blocked states are applied only when they differ, and the same aroom run snapshot is
skipped instead of duplicated. The summary prints imported/skipped counts for
projects, issues, blocked tasks and runs.

Akoso reads the repo's `.agent/config.json` as a fallback until an `.akoso/config.json`
exists, so nothing in the repository needs to change just to inspect the imported
board. Compare the Akoso board (and project counts) with aroom's dashboard for open,
done and blocked tasks before moving a project.

## 3. Run both side by side

Recommended order for the observation period:

1. Stop aroom's **supervisor** so it cannot start new loops, or stop it completely if
   no project still needs aroom unattended.
2. Leave aroom's UI on `4400` if you want to compare the two dashboards.
3. Leave Akoso autopilot off (`limits.autopilot` defaults to `false`). Use the Akoso
   board, issues and history read-only, or run a single throwaway task manually with
   `akoso run <task> -p <project>`.
4. Never point both tools at the same task at once. If you need aroom to keep working
   while you evaluate Akoso, use a different project (or run aroom manually on one task
   with `aroom run <project> <task>`).

### Stopping aroom's project loops and services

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

## 4. Turn on Akoso autopilot, one project at a time

Start with a single canary project. For that project only:

```bash
# 1. aroom is stopped for this project (step above)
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

## 5. Roll back to aroom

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

## 6. Retire aroom (only after cutover is confirmed)

Leave aroom untouched until the Release 1.0 status checklist above is
complete and the canary project has run end to end on Akoso. Then make the
single intended aroom edit: mark aroom as retired in its own `README.md`
(pointing at Akoso), keeping its files as history. Do not delete or rewrite
aroom's registry, task files or run history. This repository never edits
aroom.

## Release 1.0 verification notes

`akoso --version` and `akoso version` print `akoso 1.0.0`. Release tags must
match the `version` in `package.json` (`v1.0.0` for this release). The
compiled executable embeds the built dashboard (`--asset dist/web`), so
`install.sh` / `install.ps1` only need to download one file per platform.
