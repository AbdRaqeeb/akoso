---
title: CLI reference
sidebar_position: 4
---

Every command takes `--help`-style usage when called wrongly, and most take `--json` for scripts. Commands that act on a project take `-p <project>`, or use the project of the folder you're in.

## All commands

```text
  init [path] [--name N]     Detect, write .akoso/config.json, register
  add <path> [--name N]       Register a repo that already has a config
  track <path> [--name N]     Register read-only (no .akoso writes)
  remove <project>            Unregister (the repo is untouched)
  rename <project> <new>      Rename a project, keeping its issues and runs
  projects [--json]           List registered projects
  config <project> [key] [v]  Show, read or set a config key
  sync [project] [--all]      Import tasks from PLAN.md / files / GitHub into issues
  import aroom [--from P]     Import an Agent Room registry, tasks, blocked and last runs
  issue <command>             Create, list, edit, close, comment on issues
  goal new|list|show|link      Mission and project goals with issue progress
  routine new|list|show|edit|enable|disable|remove|trigger  Scheduled and webhook issue templates
  plan <goal> [-p project]     Run the lead read-only and draft a plan for a goal
  portfolio list|new|show|add-project|remove-project  Portfolios, their mission, budget and projects
  comment KEY "text"           Post a human reply on a task thread (resumes a waiting run)
  ui [--host H] [--port P]    Serve the dashboard and board (default 127.0.0.1:4500)
  token [--new | --clear]     Show, rotate or remove the dashboard sign-in token
  user <add|list|remove|reset-password>  Invite, list, remove or reset dashboard users
  access <project> | grant | revoke    List or change project members and roles
  key <new|list|revoke>       Create, list or revoke API keys
  run [task] [--mock] [--merge] Build, check, verify a task (the next ready one if omitted)
  verify <task> [-p project]  Verify a built run and mark it passed or fixing
  start <project>             Turn autopilot on for a project
  pause <project>             Turn autopilot off for a project
  supervise [--once]          Run the scheduler supervisor in the foreground
  merge <task>                Squash-merge a passed task, mark it done, push if enabled
  clean <task>                Remove the task worktree and branch; back to To do
  runs [-p P] [--all]         Recent runs
  prune [--dry-run] [--json]  Delete old run folders and VACUUM the database
  backup [path]               Write a consistent DB + config backup archive
  restore <file>              Restore a backup archive (services must be stopped)
  agent <runner> "prompt" | agent issue|comment|block|ask  Run an agent or its tools
  mcp                         Run the MCP stdio server for agent tools
  agents [-p P] | show|pause|resume|reassign|terminate ...  Manage named agents
  skills list|add <path|git url>|remove  Manage shared SKILL.md folders
  secret set|list|remove           Per-project secrets (values read from stdin)
  template export|import            Export or import a team template (never secrets)
  approvals [--all] [--json]   List pending approvals
  approve <id> [--note TEXT]  Approve a pending request
  reject <id> [--note TEXT]   Reject a pending request
  revise <id> --note TEXT      Request changes from the requester
  costs [-p P] [--by agent|issue|project|model|month] [--from DATE] [--to DATE] [--json]  Cost totals
  budget set|list|remove          Monthly USD caps for agents, projects and portfolios
  adapters                    List runners and task sources
  doctor                      Check database, git, bash, runners, projects
  install [--service]         Put akoso on PATH and set up services
  uninstall                   Remove the launcher and services
  --version, version          Print the version

```

## Projects

```bash
akoso init [path] [--name N]        # detect, write .akoso/config.json, register
akoso add <path> [--name N]         # register a repo that already has a config
akoso track <path> [--name N]       # register read-only
akoso projects                      # list
akoso config <project> [key] [value]   # values are parsed as JSON when they can be
akoso sync [project] [--all]        # import tasks from the plan file / files / GitHub
akoso rename <project> <new>
akoso remove <project>
```

## Issues

```text
  new "Title" [--body B] [--accept A]... [--label L]... [--priority 0-4]
              [--assignee NAME] [--parent KEY] [--blocked-by KEY]... [--status S]
  list        [--status S] [--label L] [--assignee NAME] [--search TEXT] [--all] [--json]
  show KEY    [--json]
  edit KEY    [--title T] [--body B] [--status S] [--priority 0-4] [--assignee NAME|-]
              [--label L]... (replaces labels) [--parent KEY|-] [--blocked-by KEY]... [--unblock KEY]...
  close KEY   [--cancel]
  comment KEY "text" [--author NAME]
  next        Show the issue an agent would pick next
```

## Runs

```bash
akoso run [task] [-p P] [--mock] [--merge] [--fresh]   # the next ready task if omitted
akoso verify <task>       # verify a built run again
akoso merge <task>        # squash-merge a passed task
akoso clean <task>        # discard worktree and branch; back to To do
akoso comment KEY "text"  # reply on a task thread (resumes a waiting run)
akoso runs [-p P] [--all]
```

## Autopilot and control

```bash
akoso start <project>     # autopilot on
akoso pause <project>     # autopilot off
akoso supervise [--once]  # the scheduler, in the foreground
akoso approvals [--all]
akoso approve <id> [--note TEXT]
akoso reject <id> [--note TEXT]
akoso revise <id> --note TEXT
akoso costs [-p P] [--by agent|issue|project|model|month] [--from DATE] [--to DATE]
```

### goal

```text
Usage: akoso goal <command> [options]

  new "Title" [--body TEXT] [-p PROJECT] [--parent ID] [--owner AGENT] [--status S] [--json]
              Without -p this creates the mission (project-less goal).
  list        [-p PROJECT] [--json]     Show the goal tree with issue progress
  show ID     [--json]                  Goal details, chain and linked issues
  link KEY GOAL [-p PROJECT] [--json]   Link an issue to a goal (mission or same-project goal)
```

### routine

```text
Usage: akoso routine <command> [options]

  list [-p PROJECT] [--json]
  new "Name" --cron "* * * * *" [--title TEXT] [--body TEXT] [-p PROJECT]
      [--assignee AGENT] [--labels a,b] [--acceptance a,b] [--priority 0-4]
      [--disabled] [--json]
  show <id|name> [-p PROJECT] [--json]
  edit <id|name> [-p PROJECT] [--name N] [--cron EXPR] [--title T] [--body B]
      [--assignee AGENT|none] [--labels a,b] [--acceptance a,b] [--priority N]
      [--enable | --disable] [--rotate-secret] [--json]
  enable <id|name> [-p PROJECT] [--json]
  disable <id|name> [-p PROJECT] [--json]
  remove <id|name> [-p PROJECT] [--json]
  trigger <id|name> [-p PROJECT] [--payload JSON] [--now ISO] [--json]

Cron expressions have five UTC fields: minute hour day-of-month month day-of-week.
Templates support {{date}} (UTC YYYY-MM-DD) and {{payload.path.to.value}}.
Webhooks: POST /hooks/routines/<id> with X-Akoso-Signature: sha256=<HMAC-SHA256 hex>.
```

### portfolio

```text
Usage: akoso portfolio <command> [options]

  list [--json]                                  Show visible portfolios
  new "Name" [--description TEXT] [--mission TITLE] [--body TEXT] [--json]
                                                 Create a portfolio with its mission goal
  show ID [--json]                               Projects, mission, budget, agents and counts
  add-project PORTFOLIO PROJECT [--json]         Assign a project to a portfolio
  remove-project PORTFOLIO PROJECT [--json]      Move a project back to the default portfolio
  delete PORTFOLIO [--json]                      Delete an empty non-default portfolio
```

### budget

```text
Usage: akoso budget <command> [options]

  set <agent|project|portfolio> <target> <usd> [--json]
                                          Create or update a monthly cap
  list [--json]                           Show caps with this month's spend and percent
  remove <scope> <target> [--json]        Remove a budget
```

### agents

```text
akoso agents [-p project] [--json]
akoso agents show <name> [-p project] [--json]
akoso agents pause <name> [-p project] [--json]
akoso agents resume <name> [-p project] [--json]
akoso agents reassign <name> <to> [-p project] [--json]
akoso agents terminate <name> [-p project] [--json]
```

### secret

```text
Usage: akoso secret <command> [options]

  set <NAME> [-p PROJECT] [--json]       Store or update a secret (value read from stdin)
  list [-p PROJECT] [--json]             List secret names and metadata (never values)
  remove <NAME> [-p PROJECT] [--json]    Remove a project secret

Secret values are read from stdin, never from command-line arguments:
  printf %s "$VALUE" | akoso secret set API_KEY -p my-project
```

### skills

```text
Usage: akoso skills <command> [options]

  list [-p PROJECT] [--json]              List shared and repo SKILL.md folders
  add <path|git-url> [--name N] [--force] [--json]
                                          Copy/clone a skill into <config>/skills/
  remove <name> [--json]                  Remove a skill from the shared library
```

### template

```text
Usage: akoso template <command> [options]

  export [-p PROJECT]                 Print the project template JSON (agents, skills,
                                      routines, policy, budgets; never secrets)
  import <file|-> [-p PROJECT] [--json]
                                      Import a template file (or stdin with -) into a project

Examples:
  akoso template export -p my-project > team.json
  akoso template import team.json -p new-project
```

### user

```text
usage:
  akoso user add <email> [--name N] [--admin]
  akoso user list
  akoso user remove <email>
  akoso user reset-password <email>
```

### key

```text
usage:
  akoso key new [--name N]
  akoso key list
  akoso key revoke <id>
```

### access

```text
akoso access <project>
akoso access grant <project> <email> <owner|member|viewer>
akoso access revoke <project> <email>
```

### agent

```text
Usage: akoso agent <runner> "prompt" [options]
       akoso agent issue new "title" [options]
       akoso agent comment "text"
       akoso agent block KEY
       akoso agent ask "question"

Run one agent session by hand and watch its events. It works in the project's
repo (or --cwd) with the runner's usual permissions, so point it at a scratch
folder for experiments. The run, its events and its cost are recorded.

Inside a run (AKOSO_PROJECT, AKOSO_TASK and AKOSO_RUN_ID set), the tools talk to
the current task: file a follow-up issue, comment on its thread, mark it blocked
by another issue, or ask a person a question (which pauses the run).

  -p, --project NAME   project (default: the repo you are in)
  --model M            model id or alias
  --role R             builder | verifier | researcher (default researcher)
  --cwd DIR            where the agent works (default: the project's repo)
  --timeout MIN        stop after this many minutes (default 10)

Tool options:
  akoso agent issue new "title" [--body TEXT] [--blocks KEY]... [--label L]... [--json]
      Files a follow-up issue in the current project, with --blocks marking it
      blocked by each KEY (repeatable; labels and keys may be comma-separated).
  akoso agent comment "text" [--json]
      Posts on the current task's thread as the agent.
  akoso agent block KEY [--json]
      Marks the current task as blocked by KEY.
  akoso agent ask "question" [--json]
      Posts the question on the thread and pauses the run until a person replies.
```
