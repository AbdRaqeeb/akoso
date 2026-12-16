---
title: Routines
---

`/routines` lists issue templates that open new issues on a schedule or from a webhook, and wake their agent.

![Routines](/img/screens/routines.png)

Each routine shows its cron in plain words ("Every Monday at 09:00 UTC"), the issue it creates, the assignee, labels, priority and when it last ran.

- **New routine**: name, project, cron, issue title/body/labels/acceptance, assignee, priority.
- **Trigger**: create the issue now, without waiting for the schedule.
- **Edit**, **Disable/Enable**, and the bin icon to delete.
- **Webhook & signature**: the URL (`POST /hooks/routines/<id>`) and the secret for signing requests, so CI or another service can trigger it. Rotating the secret breaks old callers.

Times are UTC. The supervisor must be running for schedules to fire.
