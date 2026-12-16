---
title: Autopilot
---

With autopilot on, the **supervisor** keeps a project moving: it picks ready tasks, runs them, verifies, merges (if you allow it), and starts the next, within the limits you set.

## Turn it on

```bash
akoso start acme-shop     # autopilot on
akoso pause acme-shop     # autopilot off; running work finishes
```

or tick **Autopilot** in the project's [Settings tab](../pages/project.md#settings).

The supervisor must be running: either as a service (`akoso install --service`, see [Services](../operate/runbook.md#services)) or in a terminal with `akoso supervise`.

## What it does each tick

- Starts builders for ready issues, up to `limits.builders` at once (default 1).
- Starts verifiers for built work, up to `limits.verifiers` (default 2).
- Merges passed work one at a time per project, if `limits.auto_merge` is on. If not, it files a merge approval.
- Fires due [routines](../pages/routines.md) and agent heartbeats.
- Checks budgets: at 100% it starts nothing new for that project, agent or portfolio.
- Notices stalled runs, rotates to the next `fallbacks` model on quota or rate-limit errors, and requeues a failed run up to `limits.requeue_attempts` times before marking it blocked.
- After a crash or reboot, picks running work back up from where it was.

## Which task goes next

Ready means status **To do**, nothing it waits on is unfinished, and its assignee (if any) isn't paused. Lowest priority number first (0 is the most urgent), then the order on the board. Check with `akoso issue next`.

## Safe defaults

Autopilot is **off** for new projects, and **auto-merge is off**, so a fresh project never merges anything without you. A good way in:

1. Run a few tasks by hand and watch them.
2. Turn autopilot on with auto-merge off: work piles up in review for you to merge.
3. When you trust the checks, turn auto-merge on.
