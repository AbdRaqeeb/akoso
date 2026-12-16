---
title: Skills
---

A skill is a folder with a `SKILL.md` (a short front matter with `name` and `description`, then instructions). Agents get the skills named in their [agent file](../guide/agents.md#named-agents); before each run Akoso copies them into the runner's skills folder.

`/skills` lists:

- **Shared library**: skills in your config folder (`~/.config/akoso/skills/`), available to every project.
- **Repo skills**: `.akoso/skills/` in each project, checked in with the code.

For each: its description and which agents use it. Filter by project.

Add a shared skill from a folder or a git URL:

```bash
akoso skills add ./my-skills/testing
akoso skills add https://github.com/acme/agent-skills.git --name house-style
akoso skills list
```

A run fails early, with a clear message, if an agent asks for a skill that doesn't exist.
