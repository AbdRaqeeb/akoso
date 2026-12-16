---
title: Tasks and runs
---

## Where tasks come from

Set by `tasks.source` in `.akoso/config.json`:

- **markdown** (default when a plan file exists): lines like `- [ ] **M1.2 Title** — details` in `docs/PLAN.md`. `akoso sync` imports new lines and updates changed ones; a merge ticks the line (`[x]`). `tasks.id_regex` says what a key looks like.
- **native**: issues exist only in Akoso (board, `akoso issue new`, routines, the lead agent).
- **files** and **github**: a folder of task files, or GitHub issues.

Native issues can be added to any project, whatever its source.

## Writing a good issue

- **Title**: the change, not the problem ("Add rate limiting to /products").
- **Body**: context the agent can't find in the code.
- **Acceptance** (`--accept`, repeatable): testable statements. The verifier reads these.
- **Labels** decide [execution policy](#execution-policy) and help filtering.
- **Waits on** (`--blocked-by`): issues that must be done first.
- **Assignee**: a named agent; empty means *any agent*.

## Starting a run

- Card → **Run** (or **Resume** to continue the latest run).
- `akoso run <key>`, or `akoso run` for the next ready task.
- Autopilot picks ready tasks by itself.

Add `--merge` to merge straight after a pass, `--fresh` to throw away an earlier attempt, `--mock` to use the mock agent.

## The pipeline

| Step | What happens | If it fails |
| --- | --- | --- |
| Setup | `commands.setup` runs in the new worktree (`npm install` …), plus `.akoso/env.sh` if present. | Run fails; card shows the log. |
| Brief | `brief.md`: task, acceptance, goal chain, project rules, skills. | — |
| Research | Only when `research.required`, or `research.auto` and the task matches `research.triggers`. Notes go to `docs/research/`. | Run fails if research is required. |
| Build | The builder works and commits on `akoso/<key>`. | Model rotation on quota errors; otherwise *needs you*. |
| Checks | Each command in `commands.checks` runs on the branch. | Output goes back to the builder for a fix round. |
| Verify | The verifier (or the policy's stages) writes `verify.md` ending PASS or FAIL. | FAIL starts a fix round. |
| Fix rounds | Build → checks → verify again, up to `limits.fix_rounds` (default 2). | After the last round: *needs you*. |
| Integration gate | Latest base merged into the branch; `commands.pre_merge` runs. | *Branch breaks with main*: let the agent fix or resolve here. |
| Merge | Squash merge into `base_branch`, plan line ticked. | Conflicts, hooks or a dirty main checkout: *needs you*. |
| Push | Only if `push.enabled`. | *Push failed*, with a retry button. |

Merges are queued per project, one at a time, so two passing branches never race.

## Questions mid-run

An agent can stop and ask (`akoso agent ask` inside a run). The card shows **Waiting for a reply** and the question. Type your answer in the box at the bottom of the card, or `akoso comment <key> "answer"`, and the same agent session continues where it stopped.

![A run waiting for an answer](/img/screens/board-question.png)

## Execution policy

`policy` in the project config maps labels to the agents that must verify, in order:

```json
"policy": {
  "security": ["reviewer", "security-auditor"],
  "docs": []
}
```

An issue labelled `security` is checked by `reviewer` then `security-auditor`; the first FAIL sends it back. `docs` issues skip verification. Issues with no matching label use the normal verifier.

## Run artifacts

Every run keeps its files under `~/.local/share/akoso/runs/<project>/<key>/<run>/`. The card links them; `akoso runs` lists recent runs. Old run folders are pruned after `retention.runs_days` (30), keeping the last 3 per task.
