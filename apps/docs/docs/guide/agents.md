---
title: Agents
---

Akoso drives agent CLIs you already use and are signed in to. It never holds your model API keys.

## Runners and roles

Each project says which runner does each role, in `.akoso/config.json` or the project's [Settings tab](../pages/project.md#settings):

```json
"agents": {
  "builder":    { "runner": "claude",   "model": "", "timeout_min": 60 },
  "verifier":   { "runner": "opencode", "model": "", "timeout_min": 40 },
  "researcher": { "runner": "claude",   "model": "", "timeout_min": 40 },
  "lead":       { "runner": "claude",   "model": "", "timeout_min": 30 }
}
```

An empty model means the CLI's own default. Using a **different** runner or model for the verifier than for the builder catches more mistakes.

`fallbacks` lists models to rotate to on quota or rate-limit errors, in order.

## Named agents

For more control, add files under `.akoso/agents/`:

```markdown title=".akoso/agents/builder.md"
---
role: builder
runner: claude
model: claude-sonnet-5-5
manager: lead
skills: [typescript, testing]
heartbeat: 60
wake_on: [assigned, commented, approved]
timeout_min: 60
---

Write small, tested changes. Keep the diff focused on the task.
```

- **role**: builder, verifier, researcher or lead.
- **instructions**: the text after the front matter, added to every brief this agent gets.
- **skills**: names of skill folders to give it (see [Skills](../pages/skills.md)).
- **manager**: who it reports to; drawn on the [Organization](../pages/organization.md) chart.
- **heartbeat**: minutes between scheduled wake-ups; **wake_on**: events that wake it early.
- **mcp**: MCP servers for this agent, with `${secret:NAME}` references to [project secrets](../pages/project.md#settings).

Assign issues to a named agent by name. On the Agents tab (or `akoso agents pause|resume|reassign|terminate`) you can pause an agent, move its open work to another, or stop it.

## Tools agents can use

Inside a run, agents can call:

```bash
akoso agent issue new "Follow-up: add tests for X"   # file a new issue
akoso agent comment "Found the cause; fixing"        # post on the task thread
akoso agent ask "Should totals round half-up?"       # ask you and wait
akoso agent block M1.3                               # mark something blocked
```

The same tools are available over MCP with `akoso mcp`.

## Running an agent by hand

```bash
akoso agent claude "Explain the checkout flow" --cwd ~/src/acme-shop
```

It records the session, events and cost like any run.
