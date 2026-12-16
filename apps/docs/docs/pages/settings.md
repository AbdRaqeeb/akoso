---
title: Settings
---

Settings are grouped by what they apply to: **Account** (you), **Install** (everyone, admins only) and **Project** (one project, its owners only). Each section has its own address, so you can bookmark or share a link to it. On a phone, **Settings** opens the list and each section opens full screen, with **‹ Settings** to go back.

![Settings](/img/screens/settings.png)

## Account

| Section | Address | What it does |
| --- | --- | --- |
| **Profile** | `/settings/profile` | Change your name. To use a different email, ask an instance admin. |
| **Password** | `/settings/password` | Change your password. It needs your current one, and signs you out in every other browser. |

The same two forms are in the account menu: click your name at the bottom of the sidebar.

## Install

Only instance admins see this group.

| Section | Address | What it does |
| --- | --- | --- |
| **Users** | `/settings/users` | Everyone with an account. **Reset password** makes a reset link to send them; **Remove** takes their access away. |
| **Invites** | `/settings/invites` | Invite someone by email (name optional) and see pending invites. With no mail server, the link is shown for you to send. |
| **API keys** | `/settings/api-keys` | Create a key with a label ("laptop", "CI"), copy it once, revoke it later. Use it as `Authorization: Bearer <key>`. |

Project roles (owner, member, viewer) are set in each project's [Members tab](project.md#members).

## Project

Pick the project at the top of the group. Only the project's owners can change these. A project's **Settings** tab opens this group for that project.

| Section | Address | What it does |
| --- | --- | --- |
| **Agents and autopilot** | `/settings/projects/<name>/agents` | Runner and model for each role (builder, verifier, researcher, lead), and whether autopilot keeps scheduling this project. |
| **Fallbacks** | `/settings/projects/<name>/fallbacks` | Runner and model pairs to rotate to on quota or rate-limit errors, tried top first. |
| **Secrets** | `/settings/projects/<name>/secrets` | Values agents can use without them being written in config. A value is never shown again after you save it. |
| **History** | `/settings/projects/<name>/history` | Every change to the project's config and agent files, with who made it, the diff and **Roll back**. |

Instance-wide settings that aren't in the dashboard (the listen address, base URL, retention, telemetry) are in `~/.config/akoso/settings.json`; see [Configuration](../operate/configuration.md).
