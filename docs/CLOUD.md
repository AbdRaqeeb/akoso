# Room for a hosted Akoso

This is a design note, not a promise. Akoso today is local: one machine, one
SQLite file, and agents running next to the repositories. Akoso 1.0 includes
real users and per-project roles (T9b), so a hosted version can be added later
without a rewrite.

## What a hosted version would add

- **A control plane** for workspaces, users, invitations, roles and billing.
  Today the workspace is implicit (one default workspace per install) and the
  instance admin is the person who finishes `/setup`. A hosted service would
  give each customer one or more workspaces and let people belong to several.
- **Sign-in options:** keep email + password and add the social providers that
  are already wired but disabled by config (Google, GitHub), plus real email
  delivery (Resend/SMTP) instead of the `log` email sender.
- **A dashboard at a real URL:** `server.base_url` and `server.trusted_origins`
  drive secure cookies and CORS checks already; nothing is tied to localhost.
- **Managed runners** for teams that do not want to keep a laptop awake.

## What stays on users' machines or runners

- **Repositories and agents.** The code checkout, worktrees, git operations and
  coding-agent CLIs run where the repo lives: on a developer's machine, a
  build box, or a hosted runner. Only metadata, issues, runs, artifacts and
  activity go to the central database; big logs and diffs stay as files in the
  run's artifact folder and the database stores their path.
- **Talks back over an API key.** A remote agent/CLI authenticates with
  `Authorization: Bearer <key>` (created by an admin in Settings or
  `akoso key new`). Each key belongs to a user, so attribution, roles and
  project visibility work the same as in the browser. A runner only sees the
  projects its user can see and can only take the actions its role allows.
- **Offline tolerance.** Because the machine next to the repo does the work,
  a short network outage does not stop a running agent; when it reconnects it
  syncs state and the dashboard refetches through the change feed.

## What would change in the code, without changing the shape

- **Storage:** all SQL already lives behind repositories, so a hosted store can
  sit behind the same interfaces while local keeps SQLite. Auth tables stay in
  the same store.
- **Workspaces and visibility:** project lists already go through workspace +
  membership, never "all rows"; a hosted version turns the single workspace
  into real organizations without changing route permission checks.
- **Access checks:** the one table in `packages/core/src/services/access.ts`
  stays the source of truth; the web UI only mirrors it to hide buttons.
- **Email and social login:** both are already interfaces/config, so hosted
  implementations swap in behind `EmailService` and `auth.google` /
  `auth.github`.
- **Live updates:** the SSE stream sends a version number today; a hosted
  deployment can put a fan-out broker or sticky workers behind `/api/changes`
  and keep the same filtered refetch model.

## Not built now

No hosting, accounts service, billing, runner scheduler or multi-tenant admin
UI is part of the local product. The local bypass, `/setup`, invite/reset links
and API keys are the complete auth model for now.
