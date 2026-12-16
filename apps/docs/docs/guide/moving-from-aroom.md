---
title: Moving from aroom
---

Akoso replaces Agent Room (aroom). Both can run on the same machine at the same time, so you can switch one project at a time and roll back.

| | aroom | Akoso |
| --- | --- | --- |
| Dashboard | port 4400 | port 4500 |
| Branches | `agent/<task>` | `akoso/<task>` |
| Config in repo | `.agent/config.json` | `.akoso/config.json` (reads `.agent/` as a fallback) |
| Data | aroom's folders | `~/.local/share/akoso` |

## In short

1. Install Akoso next to aroom.
2. `akoso import aroom`: copies aroom's registry, tasks, blocked states and last runs. It never writes to aroom and is safe to run again.
3. For one project: stop aroom's loop for it, check the Akoso board matches, then `akoso start <project>`.
4. Repeat per project. Only one tool should schedule a given project at a time.
5. When everything runs on Akoso, retire aroom.

The full checklist, with the commands to stop aroom's services on each system and how to roll back, is in the [Cutover guide](/design/CUTOVER).
