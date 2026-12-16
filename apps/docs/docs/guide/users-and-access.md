---
title: Users and access
---

Akoso has real accounts, so several people can share one install and each sees only their projects.

## On your own machine

Requests from the same machine (`127.0.0.1`) are trusted as the admin: no login. This is `auth.local_bypass` in `settings.json`; set it to `false` if other people use your computer.

## First run

The first visit to the dashboard opens **/setup** to create the **instance admin** (name, email, password, at least 8 characters). If you open it from another device, it also asks for the one-time setup code that `akoso ui` prints in its terminal.

Before setup, the old shared token (`akoso token`) still works. After setup it doesn't; use accounts or API keys.

## Adding people

```bash
akoso user add sam@example.com --name "Sam"          # prints an invite link
akoso user add lee@example.com --name "Lee" --admin  # another instance admin
akoso user list
akoso user reset-password sam@example.com            # prints a reset link
akoso user remove sam@example.com
```

There's no mail server in a local install, so invite and reset links are printed (and written to the log). Send the link yourself. Invites expire after 7 days. Admins can do the same from **Settings → Users**.

## Your own account

Change your name or password in **Settings → Account**, or from the account menu (click your name at the bottom of the sidebar; on a phone, the person icon in the top bar). Changing the password needs the current one, and signs you out everywhere except this browser. Forgot it? An admin runs `akoso user reset-password you@example.com` and sends you the link.

## Per-project roles

| Role | Can |
| --- | --- |
| **viewer** | See the project's board, runs, costs and activity. |
| **member** | Everything a viewer can, plus create and edit issues, run, comment, answer questions and approve. |
| **owner** | Everything a member can, plus change settings and secrets, and manage members. |
| **admin** (instance) | Everything, in every project, plus users, budgets and portfolios. |

```bash
akoso access acme-shop                                  # list members
akoso access grant acme-shop sam@example.com member
akoso access revoke acme-shop sam@example.com
```

Or the project's [Members tab](../pages/project.md#members).

People who aren't members of a project can't see it at all: it's missing from every list and its pages return *not found*, so even the name doesn't leak.

## API keys

For scripts, CI and other machines:

```bash
akoso key new --name "CI"     # shows the key once
akoso key list
akoso key revoke <id>
```

Send it as `Authorization: Bearer <key>`. A key acts as the user who made it, with that user's project roles.

## Reaching the dashboard from other devices

By default the dashboard listens only on `127.0.0.1`. To reach it from your phone or another computer, listen on your network (`akoso ui --host 0.0.0.0`, or `--listen` when installing the service) and set `server.base_url` in `settings.json` to the address people will use, for example `http://192.168.1.20:4500`. Put it behind HTTPS (a reverse proxy, or Tailscale) before using it outside your home network.
