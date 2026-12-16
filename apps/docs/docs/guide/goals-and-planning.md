---
title: Goals and planning
---

Goals say *why* the work exists. Every brief an agent gets includes the chain from its issue up to the mission, so agents make choices that fit.

## Mission and goals

- The **mission** is the top goal, with no project. A portfolio has its own mission.
- **Project goals** sit under it. Issues link to one goal.
- Progress is counted from linked issues: done out of total.

```bash
akoso goal new "Ship the Acme store by Q1"                       # the mission
akoso goal new "Checkout that converts" -p acme-shop --parent 1   # a project goal
akoso goal link M1.4 2 -p acme-shop                               # link an issue
akoso goal list
```

Or use **New goal** on the [Goals](../pages/goals.md) page, and the **Goal** field on a card.

## Let the lead agent plan

**Plan with lead** on a goal (or `akoso plan <goal> -p <project>`) runs the project's lead agent **read-only** in the main checkout. It reads the code and the goal, then drafts issues:

- each draft lands in **Backlog** with the label `draft`, linked to the goal
- drafts can wait on each other and suggest an assignee
- one **plan approval** is filed for the whole set

![A goal with three drafts waiting for approval](/img/screens/goals.png)

Read the drafts on the board, edit or delete any you don't want, then **Approve plan** (on the goal, in Approvals or `akoso approve <id>`). Approved drafts move to To do and autopilot can pick them up. **Revise** sends the plan back to the lead with your note; **Reject** drops it.

## Routines: recurring work

A routine opens an issue on a schedule or when a webhook is called, for example a weekly dependency update or a nightly flaky-test sweep:

```bash
akoso routine new "Weekly dependency check" --cron "0 9 * * 1" \
  --title "Update dependencies" -p acme-api --labels chore
```

Each routine also has a signed webhook (`POST /hooks/routines/<id>`, HMAC signature) so CI or another tool can trigger it. See [Routines](../pages/routines.md).
