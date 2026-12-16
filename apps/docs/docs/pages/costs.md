---
title: Costs
---

`/costs` shows what agents spent and the monthly budgets.

![Costs](/img/screens/costs.png)

## Budgets

Monthly caps in US dollars for an **agent** (across all projects), a **project** or a **portfolio**:

- at **80%** you get a warning in Needs you
- at **100%** nothing new starts for it; running work finishes
- **Raise cap**, or **Override once** (an approval) to keep going this month

**Add budget**, **Edit** and **Remove** need owner rights for a project budget and admin rights for agent and portfolio budgets. CLI: `akoso budget set project acme-shop 50`.

## Spend

Filter by project and dates, and group by **agent, issue, project, model or month**. The tiles show total spend, tokens in, out and total, and the number of runs. Costs are recorded when an agent session finishes, from what the CLI reports.

CLI: `akoso costs --by model --from 2026-12-01`.
