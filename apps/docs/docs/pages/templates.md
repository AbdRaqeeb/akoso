---
title: Templates
---

A template is a project's **team** as one JSON file: agents, skills, routines, policy and budgets. Use it to set up a new project like an existing one, or to share a setup.

![Templates](/img/screens/templates.png)

- **Target project**: where imports go, and what exports come from.
- **Template library**: templates saved in `~/.config/akoso/templates/`. Import one with a click.
- **Import from a file or JSON**: choose a `.json` file or paste it. Agents, skills, routines, policy and budgets with the same names are replaced.
- **Export current project** and **Save as a library template**.

**Secrets are never exported or imported.** Imported routines get new webhook secrets.

CLI: `akoso template export -p acme-shop > team.json`, `akoso template import team.json -p acme-api`.

Owner or admin rights are needed.
