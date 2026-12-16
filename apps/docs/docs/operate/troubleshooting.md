---
title: Troubleshooting
sidebar_position: 2
---

Start with `akoso doctor`. Most problems also show up in [Needs you](../guide/needs-you.md) with a fix button.

### The dashboard is blank or won't load

- Is it running? `curl -s http://127.0.0.1:4500/api/health`. If not, check the [logs](runbook.md#logs) and start it.
- *Port 4500 is in use*: something else (an old `akoso ui`) holds it. Stop it, or use `--port`.
- From another device: the dashboard listens on `127.0.0.1` unless you set `--host`/`--listen`.
- After an upgrade, reload with the cache cleared.

### I'm asked for the setup code

You opened `/setup` from another device before an admin existed. The code is printed in the terminal running `akoso ui` (for a service, in its log). Or open the dashboard on the machine itself.

### "The old access token no longer works after setup"

Once an admin exists, the shared token stops working. Sign in with email and password, or create an API key (`akoso key new`).

### Every run fails at the checks

Look at the first check's log in the card. Usually the command is wrong for your project: run it by hand in the repo, then fix it with `akoso config <project> commands.checks '["npm run lint","npm test"]'`. Remember npm needs `npm run <script>` for anything except `test`.

### "The agent CLI could not be started"

The service can't find the CLI. Services start with a minimal `PATH`:

- Check `which claude` (or the runner's CLI) in your shell.
- `akoso doctor` shows which runners it can find.
- Reinstall the services from a shell where the CLI is on `PATH` (`akoso install --service`), or link the CLI into `/usr/local/bin` or `~/.local/bin`.

### "Merge waiting: the main checkout has uncommitted changes"

Akoso never merges into a dirty checkout. Commit or stash your changes in the main repo folder, then **Retry merge**. Don't edit in the main checkout while autopilot is merging.

### A run seems stuck

After 10 minutes without progress it shows as **Stalled** with **Stop** and **Resume**. To stop it from the CLI, `akoso clean <key>` discards it. After a reboot, the supervisor picks running work back up by itself.

### "Model quota or rate limit hit"

Add fallback models in project settings so Akoso rotates instead of stopping, or wait and **Resume**.

### A project disappeared from the dashboard

You're not a member of it, or its folder is gone (marked *folder missing* on Projects). Admins see every project; ask one to `akoso access grant` you.

### The database is locked

Another `akoso` process holds it in a long write. It usually clears in seconds. If it doesn't, stop the services, make sure no `akoso` process is left (`ps aux | grep akoso`), and start again.

### Something else

Run with `AKOSO_LOG_LEVEL=debug`, reproduce, and look at the log and the run's `events.ndjson`.
