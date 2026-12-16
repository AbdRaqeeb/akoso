---
title: Settings
---

`/settings` has the same **Settings**, **Secrets** and **History** as a [project's Settings tab](project.md#settings), with a project picker at the top. Admins also see:

![Settings](/img/screens/settings.png)

## Users and access

- **Users**: everyone with an account, and **Remove user**.
- **Invites**: invite a person by email (name optional) and see pending invites. Without a mail server the invite link is shown for you to send.

Password resets are done from the CLI: `akoso user reset-password <email>`.

## API keys

Create a key with a label ("laptop", "CI"), copy it once, and revoke it later. Use it as `Authorization: Bearer <key>`.

Instance-wide settings that aren't in the dashboard (the listen address, base URL, retention, telemetry) are in `~/.config/akoso/settings.json`; see [Configuration](../operate/configuration.md).
