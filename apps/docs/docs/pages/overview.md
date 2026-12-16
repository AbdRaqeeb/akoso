---
title: Overview
---

`/overview` answers *is everything OK?*

![Overview](/img/screens/overview.png)

- **Headline**: *All clear* only when nothing is waiting; otherwise how many things need you, using the same problems, open questions and pending approvals counts as the sidebar's **Needs you** and **Approvals** badges. Under it, how many runs are actively running, how many projects and how many open tasks; when something is waiting, links with counts take you to [Needs you](needs-you.md) and [Approvals](approvals.md).
- **Needs you**: the top problems, including waiting agent questions with their question text and an answer box, each with its fix buttons. Pending approvals get their own card and link to `/approvals` even when there are no problems. The full problem list is on [Needs you](needs-you.md).
- **Running now**: only runs whose status is actively running, with their pipeline bar. Click one to open its card.
- **Ready to merge**: passed runs waiting for merge. Built runs waiting for the verifier are listed separately as **Waiting for verifier**; neither counts as running.
- **Other agent sessions**: Claude Code or other agent sessions running *outside* Akoso on this machine, in your projects or in other git folders. Read-only, so you can see what else is touching your repos.
- **Plugins**: panels added by configured plugins. None are enabled by default; see [Configuration](../operate/configuration.md).
