---
title: Your first task
sidebar_position: 2
---

This tutorial takes one task from idea to merged commit. It takes about 15 minutes, most of it the agent working.

You need Akoso [installed](install.md), a git repository with a clean `main`, and one agent CLI you're signed in to.

:::tip Try it without an agent first
Every command below takes `--mock`. The mock agent makes a small, harmless commit, so you can learn the flow without spending tokens.
:::

## 1. Register the project

From inside your repository:

```bash
akoso init
```

`init` looks at the repo and writes `.akoso/config.json`:

- **commands**: how to install and check the project. For a `package.json` project with `lint`, `typecheck` and `test` scripts, that's `npm install` then `npm run lint`, `npm run typecheck`, `npm run test` (pnpm, yarn and bun are detected from the lock file; Go, Python, PHP and Rust have their own defaults).
- **tasks**: where tasks come from. If the repo has `docs/PLAN.md` (or a similar plan file), its `- [ ] **ID Title**` lines become tasks. Otherwise tasks live only in Akoso.
- **agents**: which CLI builds, verifies, researches and leads. The defaults are Claude Code to build and OpenCode to verify; change them in [project settings](../pages/project.md#settings).

Commit the config before the first run, because merges need a clean base:

```bash
git add .akoso .gitignore .gitattributes .editorconfig
git commit -m "chore: add akoso config"
```

Check the commands it picked: `akoso config <project> commands`. If a check is wrong, every run will fail on it.

## 2. Add a task

Either add a line to your plan file and import it:

```markdown
- [ ] **M1.1 Add a dark mode toggle** — remembers the choice in localStorage
```

```bash
akoso sync
```

or create an issue directly, from the board's **New issue** button or the CLI:

```bash
akoso issue new "Add a dark mode toggle" \
  --body "Toggle in the header; remember the choice in localStorage." \
  --accept "Choice survives a reload" --label feature
```

**Acceptance** lines are what the verifier checks the work against. Write them as things you could test.

## 3. Run it

Open the dashboard (`akoso ui`), find the card on the **Board**, open it and press **Run**. Or:

```bash
akoso run M1.1          # or: akoso run   (the next ready task)
```

The card moves to **In progress**. Open it to watch the live events: the brief being written, the agent's tool calls, your checks running, the verifier's verdict.

![A card with its latest run](/img/screens/board-card.png)

What happens, in order:

1. **Brief.** Akoso writes the task, its acceptance lines, linked goal and project rules into `brief.md`.
2. **Research** (only for tasks that ask for it): a researcher agent writes notes into `docs/research/`.
3. **Build.** The builder works in its own worktree on branch `akoso/M1.1`, and commits.
4. **Checks.** Your own commands run on the branch. If one fails, the output goes back to the builder (up to `fix_rounds` times, default 2).
5. **Verify.** A second agent compares the work against the acceptance lines and says PASS or FAIL.
6. **Ready to merge.** The card moves to **In review**.

## 4. Merge

By default Akoso doesn't merge on its own (`limits.auto_merge` is off). A passed run creates a **merge approval**:

- press **Merge** on the card, or
- approve it on the [Approvals](../pages/approvals.md) page, or
- `akoso merge M1.1`

Before squashing, Akoso merges the latest `main` into the branch and runs the pre-merge checks again (the *integration gate*), so a branch that was fine yesterday can't break `main` today. Then it squash-merges, ticks the line in `PLAN.md` if the task came from there, and pushes if push is enabled.

The card moves to **Done**.

## 5. When it doesn't go smoothly

If checks keep failing, the agent asks a question, or the merge conflicts, the run stops and the card shows why. It also appears in **Needs you** with what happened and buttons to fix it. See [When a task needs you](needs-you.md).

## Next

- Let Akoso pick up tasks by itself: [Autopilot](autopilot.md)
- Give agents names, instructions and skills: [Agents](agents.md)
- Have a lead agent draft the tasks for a goal: [Goals and planning](goals-and-planning.md)
