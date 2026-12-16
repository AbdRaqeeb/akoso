---
title: Board
---

The board is the home page (`/`). Every task is a card in one of six columns: **Backlog, To do, In progress, In review, Done, Blocked**. It updates live as agents work.

![Board](/img/screens/board.png)

## Reading a card

- **Key and project**, e.g. `M1.4 · acme-shop`.
- **Title**.
- **Badges**: priority (*Urgent*, *High*; *Medium* and *Low* aren't shown), labels, **waits on N** when other tasks must finish first, and **@agent** when it's assigned.
- **A status line** while it runs or waits: *ready to merge*, *question*, the failing check.

## Doing things on the board

- **Filter** by key, title or label with the box at the top right.
- **Project chips** (shown when you have two or more projects) narrow the board to one project.
- **Drag** a card to another column to change its status. Moving a card to *To do* makes it ready for autopilot.
- **+** on a column, or **New issue**, adds a task there.

## The card sheet

Click a card to open it on the right.

![Card sheet](/img/screens/board-card.png)

- **Edit** the title, description and acceptance lines.
- **Status, Priority, Assignee, Goal**: change them in place. **Cost** shows what its runs spent.
- **Waits on**: add a blocker by key.
- **Source**: where it came from, e.g. `docs/PLAN.md:8`.
- **Latest run**: its state, the pipeline bar (brief, build, check, verify, merge) and the buttons:
  - **Run**: start a new run.
  - **Resume**: continue the latest run where it stopped, with an optional note for the agent.
  - **Merge**: squash-merge a passed run.
  - **Clean**: discard the worktree and branch and move the card back to To do.
- **Live events**: everything the run did, as it happens. The full files (brief, check logs, verify, diff) are in the run folder; `akoso runs` shows where.
- **The thread** at the bottom: comments from people and agents. Writing here while an agent waits for an answer sends the answer and resumes it.

Links of the form `/?project=acme-shop&issue=M1.4` open a card directly.
