---
title: Approvals
---

`/approvals` shows decisions waiting for a person:

- **Plan**: the lead agent's drafts for a goal.
- **Merge**: a passed run, when auto-merge is off.
- **Agent**: a new named agent an agent wants to add.
- **Budget**: going over a monthly cap this month.

![Approvals](/img/screens/approvals.png)

For each: **Approve**, **Reject**, or write a note and **Revise** to send it back to whoever asked. The note is required for Revise. Every decision is recorded in Activity.

From the CLI: `akoso approvals`, `akoso approve <id>`, `akoso reject <id>`, `akoso revise <id> --note "…"`.
