---
title: Projects
---

`/projects` lists every project you can see: its folder, a bar showing how its tasks split across the board columns, and how many are open and done. Read-only projects are marked **tracked**; a project whose folder is gone is marked **folder missing**.

![Projects](/img/screens/projects.png)

Click one to open its [project page](project.md).

Projects are added from the CLI (they need a folder on this machine):

```bash
akoso init ~/src/acme-shop      # detect and write .akoso/config.json, then register
akoso add ~/src/acme-shop       # register a repo that already has a config
akoso track ~/src/vendor-lib    # read-only: never writes to the repo
akoso rename acme-shop shop     # keeps issues and runs
akoso remove shop               # unregister; the repo is untouched
```
