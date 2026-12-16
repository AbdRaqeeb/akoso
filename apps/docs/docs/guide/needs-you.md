---
title: When a task needs you
---

Akoso never guesses past a real problem. When a run can't go on by itself it stops, keeps the work on its branch, and tells you in plain words what happened and what to do. Everything else keeps running.

You see these in three places: a coloured note on the card, the **Needs you** page (with a count in the sidebar), and the project's Overview tab.

![Needs you](/img/screens/inbox.png)

## What you'll see, and the usual fix

| Problem | What it means | Buttons |
| --- | --- | --- |
| **Question** | The agent asked something and is waiting. | Answer and send back |
| **Checks failing** | Your lint/test commands still fail after the fix rounds. The failing output is shown. | Let the agent fix it, Resume, Start over |
| **Verifier rejected the work** | The verifier said FAIL after the last round; its reasons are shown. | Let the agent fix it, Re-verify, Start over |
| **Branch breaks when combined with main** | Fine alone, but the latest `main` conflicts or fails checks. | Let the agent fix it, Resolve conflicts here |
| **Merge conflict** | The squash merge conflicts. | Resolve conflicts here, Let the agent fix it |
| **Merge waiting: main checkout has uncommitted changes** | Akoso won't merge into a dirty checkout. | Stash changes, Commit changes, Retry merge |
| **Merge rejected by a commit hook** | A git hook refused the squash commit. | Retry merge, Mark merged |
| **Push failed** | Merged locally; the push didn't go through. | Retry push |
| **Model quota or rate limit** | The account hit a limit and no fallback model was left. | Resume (later) |
| **The agent's account can't be used** | Billing or subscription problem on that CLI. | Fix the account, or switch the runner in settings |
| **The agent CLI could not be started** | Not installed, or not on `PATH` for the service. | Install it; see [Troubleshooting](../operate/troubleshooting.md) |
| **Run stopped at its cost budget** | Went past `limits.run_budget_usd`. | Raise the limit, or resume with a cheaper model |
| **Budget reached** | A monthly budget is at 80% (warning) or 100% (work paused). | Raise cap, Override once |
| **Stalled** | No progress for 10 minutes (30 when waiting). | Stop, Resume |
| **Blocked** | Requeued too many times. | Unblock (retry later), Start over, Discard work |

**Start over** throws the attempt away and runs fresh. **Discard work** removes the worktree and branch and moves the card back to To do (`akoso clean <key>`).

## Resolving conflicts in the dashboard

**Resolve conflicts here** opens a page that predicts which files will conflict. Press **Start resolving**, then for each file see the task's version, the base's version and an editable result: **Keep task**, **Keep base**, or edit and **Save** (or **Delete** the file). When every file is resolved, **Finish and merge** or **Finish and re-verify**. **Abort** puts everything back. If you'd rather not, **Let the agent fix it** sends the branch back to the builder with the conflict details.

## Approvals are here too

Plans, merges, new agents and budget overrides waiting for a decision show at the top of Needs you, the same as on the [Approvals](../pages/approvals.md) page.
