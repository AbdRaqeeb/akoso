---
title: Portfolios
---

A portfolio groups projects that serve one purpose, with one mission, one budget and a combined board. Every project starts in the **Default** portfolio.

`/portfolios` lists them with project and task counts. **New portfolio** asks for a name, description and mission.

Opening a portfolio shows two tabs:

**Overview**

![A portfolio](/img/screens/portfolio.png)

- Counts: projects, open, in progress, blocked, done, running.
- **Mission**: the portfolio's mission goal with every project goal under it and their progress.
- **Budget**: the portfolio's monthly cap, if any (set it on [Costs](costs.md)).
- **Projects**: each with its counts; **Add project…** and **Move to default**.
- **Org chart** and **Recent activity** for just these projects.

**Board**: one board with every task from the portfolio's projects.

**Edit** renames it or changes the mission; **Delete** works only on an empty portfolio (not Default).

CLI: `akoso portfolio list|new|show|add-project|remove-project|delete`.
