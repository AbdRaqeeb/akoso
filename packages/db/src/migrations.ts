/**
 * Numbered schema changes, applied in order. Never edit a migration that has
 * shipped: add a new one instead.
 */

export interface Migration {
    version: number;
    sql: string;
    /** Table rebuilds must run with foreign key enforcement off so dropping the old table cannot cascade. */
    disableForeignKeys?: boolean;
}

export const ISSUE_STATUSES = ['backlog', 'todo', 'in_progress', 'in_review', 'done', 'blocked', 'cancelled'] as const;
export type IssueStatus = (typeof ISSUE_STATUSES)[number];

export const APPROVAL_STATUSES = ['pending', 'approved', 'rejected', 'revision'] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

const list = (values: readonly string[]): string => values.map((v) => `'${v}'`).join(',');

export const MIGRATIONS: Migration[] = [
    {
        version: 1,
        sql: `
        CREATE TABLE projects (
            name        TEXT PRIMARY KEY,
            path        TEXT NOT NULL,
            mode        TEXT NOT NULL DEFAULT 'managed' CHECK (mode IN ('managed','track')),
            created_at  TEXT NOT NULL,
            updated_at  TEXT NOT NULL
        );

        -- Tasks. "key" is the human id (M1.9, 42); "id" is internal.
        CREATE TABLE issues (
            id          INTEGER PRIMARY KEY,
            project     TEXT NOT NULL REFERENCES projects(name) ON DELETE CASCADE ON UPDATE CASCADE,
            key         TEXT NOT NULL,
            title       TEXT NOT NULL,
            body        TEXT NOT NULL DEFAULT '',
            acceptance  TEXT NOT NULL DEFAULT '[]',
            status      TEXT NOT NULL DEFAULT 'todo' CHECK (status IN (${list(ISSUE_STATUSES)})),
            priority    INTEGER NOT NULL DEFAULT 2 CHECK (priority BETWEEN 0 AND 4),
            assignee    TEXT,
            parent_id   INTEGER REFERENCES issues(id) ON DELETE SET NULL,
            source      TEXT NOT NULL DEFAULT 'native',
            source_ref  TEXT,
            position    INTEGER NOT NULL DEFAULT 0,
            locked_by   TEXT,
            locked_at   TEXT,
            created_at  TEXT NOT NULL,
            updated_at  TEXT NOT NULL,
            closed_at   TEXT,
            UNIQUE (project, key)
        );
        CREATE INDEX issues_project_status ON issues(project, status, position);
        CREATE INDEX issues_parent ON issues(parent_id);

        CREATE TABLE issue_deps (
            issue_id       INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
            blocked_by_id  INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
            PRIMARY KEY (issue_id, blocked_by_id),
            CHECK (issue_id <> blocked_by_id)
        );
        CREATE INDEX issue_deps_blocker ON issue_deps(blocked_by_id);

        CREATE TABLE issue_labels (
            issue_id  INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
            label     TEXT NOT NULL,
            PRIMARY KEY (issue_id, label)
        );

        -- Large output (logs, events, diff, verify.md) stays on disk in artifact_dir.
        CREATE TABLE runs (
            id            INTEGER PRIMARY KEY,
            project       TEXT NOT NULL REFERENCES projects(name) ON DELETE CASCADE ON UPDATE CASCADE,
            task          TEXT NOT NULL,
            issue_id      INTEGER REFERENCES issues(id) ON DELETE SET NULL,
            state         TEXT NOT NULL,
            step          TEXT,
            branch        TEXT,
            worktree      TEXT,
            artifact_dir  TEXT,
            cost_usd      REAL NOT NULL DEFAULT 0,
            data          TEXT NOT NULL DEFAULT '{}',
            started_at    TEXT NOT NULL,
            updated_at    TEXT NOT NULL,
            finished_at   TEXT
        );
        CREATE INDEX runs_project_task ON runs(project, task, id);
        CREATE INDEX runs_state ON runs(state);

        CREATE TABLE comments (
            id           INTEGER PRIMARY KEY,
            issue_id     INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
            author       TEXT NOT NULL,
            author_kind  TEXT NOT NULL DEFAULT 'human' CHECK (author_kind IN ('human','agent','system')),
            body         TEXT NOT NULL,
            run_id       INTEGER REFERENCES runs(id) ON DELETE SET NULL,
            created_at   TEXT NOT NULL
        );
        CREATE INDEX comments_issue ON comments(issue_id, id);

        CREATE TABLE costs (
            id             INTEGER PRIMARY KEY,
            ts             TEXT NOT NULL,
            project        TEXT NOT NULL,
            task           TEXT,
            run_id         INTEGER REFERENCES runs(id) ON DELETE SET NULL,
            agent          TEXT,
            runner         TEXT,
            model          TEXT,
            input_tokens   INTEGER NOT NULL DEFAULT 0,
            output_tokens  INTEGER NOT NULL DEFAULT 0,
            cache_tokens   INTEGER NOT NULL DEFAULT 0,
            cost_usd       REAL NOT NULL DEFAULT 0
        );
        CREATE INDEX costs_project_ts ON costs(project, ts);
        CREATE INDEX costs_agent_ts ON costs(agent, ts);

        CREATE TABLE activity (
            id       INTEGER PRIMARY KEY,
            ts       TEXT NOT NULL,
            project  TEXT,
            task     TEXT,
            kind     TEXT NOT NULL,
            message  TEXT NOT NULL DEFAULT '',
            data     TEXT NOT NULL DEFAULT '{}'
        );
        CREATE INDEX activity_ts ON activity(ts);
        CREATE INDEX activity_project_ts ON activity(project, ts);

        CREATE TABLE approvals (
            id            INTEGER PRIMARY KEY,
            project       TEXT,
            kind          TEXT NOT NULL,
            status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (${list(APPROVAL_STATUSES)})),
            subject       TEXT NOT NULL,
            payload       TEXT NOT NULL DEFAULT '{}',
            requested_by  TEXT,
            decided_by    TEXT,
            note          TEXT,
            created_at    TEXT NOT NULL,
            decided_at    TEXT
        );
        CREATE INDEX approvals_status ON approvals(status, created_at);
        `,
    },
    {
        version: 2,
        sql: `
        -- The state the task source last reported (open, done, blocked, cancelled).
        -- Sync changes an issue's status only when this changes, so a source never
        -- overrides a decision made on the board.
        ALTER TABLE issues ADD COLUMN source_state TEXT;
        `,
    },
    {
        version: 3,
        sql: `
        -- better-auth core tables (admin, organization and api-key plugins included).
        -- Generated with better-auth 1.7.30 and reviewed; never run better-auth's CLI at runtime.
        CREATE TABLE "user" (
            "id" text NOT NULL PRIMARY KEY,
            "name" text NOT NULL,
            "email" text NOT NULL UNIQUE,
            "emailVerified" integer NOT NULL,
            "image" text,
            "createdAt" date NOT NULL,
            "updatedAt" date NOT NULL,
            "role" text,
            "banned" integer,
            "banReason" text,
            "banExpires" date
        );

        CREATE TABLE "session" (
            "id" text NOT NULL PRIMARY KEY,
            "expiresAt" date NOT NULL,
            "token" text NOT NULL UNIQUE,
            "createdAt" date NOT NULL,
            "updatedAt" date NOT NULL,
            "ipAddress" text,
            "userAgent" text,
            "userId" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
            "impersonatedBy" text,
            "activeOrganizationId" text
        );

        CREATE TABLE "account" (
            "id" text NOT NULL PRIMARY KEY,
            "accountId" text NOT NULL,
            "providerId" text NOT NULL,
            "userId" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
            "accessToken" text,
            "refreshToken" text,
            "idToken" text,
            "accessTokenExpiresAt" date,
            "refreshTokenExpiresAt" date,
            "scope" text,
            "password" text,
            "createdAt" date NOT NULL,
            "updatedAt" date NOT NULL
        );

        CREATE TABLE "verification" (
            "id" text NOT NULL PRIMARY KEY,
            "identifier" text NOT NULL,
            "value" text NOT NULL,
            "expiresAt" date NOT NULL,
            "createdAt" date NOT NULL,
            "updatedAt" date NOT NULL
        );

        CREATE TABLE "organization" (
            "id" text NOT NULL PRIMARY KEY,
            "name" text NOT NULL,
            "slug" text NOT NULL UNIQUE,
            "logo" text,
            "createdAt" date NOT NULL,
            "metadata" text
        );

        CREATE TABLE "member" (
            "id" text NOT NULL PRIMARY KEY,
            "organizationId" text NOT NULL REFERENCES "organization" ("id") ON DELETE CASCADE,
            "userId" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
            "role" text NOT NULL,
            "createdAt" date NOT NULL
        );

        CREATE TABLE "invitation" (
            "id" text NOT NULL PRIMARY KEY,
            "organizationId" text NOT NULL REFERENCES "organization" ("id") ON DELETE CASCADE,
            "email" text NOT NULL,
            "role" text,
            "status" text NOT NULL,
            "expiresAt" date NOT NULL,
            "createdAt" date NOT NULL,
            "inviterId" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE
        );

        CREATE TABLE "apikey" (
            "id" text NOT NULL PRIMARY KEY,
            "configId" text NOT NULL,
            "name" text,
            "start" text,
            "referenceId" text NOT NULL,
            "prefix" text,
            "key" text NOT NULL,
            "refillInterval" integer,
            "refillAmount" integer,
            "lastRefillAt" date,
            "enabled" integer,
            "rateLimitEnabled" integer,
            "rateLimitTimeWindow" integer,
            "rateLimitMax" integer,
            "requestCount" integer,
            "remaining" integer,
            "lastRequest" date,
            "expiresAt" date,
            "createdAt" date NOT NULL,
            "updatedAt" date NOT NULL,
            "permissions" text,
            "metadata" text
        );

        CREATE INDEX session_userId_idx ON session ("userId");
        CREATE INDEX account_userId_idx ON account ("userId");
        CREATE INDEX verification_identifier_idx ON verification ("identifier");
        CREATE INDEX member_organizationId_idx ON member ("organizationId");
        CREATE INDEX member_userId_idx ON member ("userId");
        CREATE INDEX invitation_organizationId_idx ON invitation ("organizationId");
        CREATE INDEX invitation_email_idx ON invitation ("email");
        CREATE INDEX apikey_configId_idx ON apikey ("configId");
        CREATE INDEX apikey_referenceId_idx ON apikey ("referenceId");
        CREATE INDEX apikey_key_idx ON apikey ("key");

        -- Workspaces: every project belongs to one (a better-auth organization).
        -- Nullable only while an install has no admin yet; ensureDefaultWorkspace
        -- assigns existing projects on first setup.
        ALTER TABLE projects ADD COLUMN workspace_id TEXT REFERENCES organization(id) ON DELETE SET NULL;
        CREATE INDEX projects_workspace_id ON projects(workspace_id);

        -- Per-project roles: owner, member, viewer.
        CREATE TABLE project_members (
            project     TEXT NOT NULL REFERENCES projects(name) ON DELETE CASCADE ON UPDATE CASCADE,
            user_id     TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
            role        TEXT NOT NULL CHECK (role IN ('owner','member','viewer')),
            added_by    TEXT REFERENCES "user"(id) ON DELETE SET NULL,
            created_at  TEXT NOT NULL,
            PRIMARY KEY (project, user_id)
        );
        CREATE INDEX project_members_user ON project_members(user_id);

        -- Attribution: who created/edited/moved things.
        ALTER TABLE issues ADD COLUMN created_by TEXT REFERENCES "user"(id) ON DELETE SET NULL;
        ALTER TABLE issues ADD COLUMN updated_by TEXT REFERENCES "user"(id) ON DELETE SET NULL;
        ALTER TABLE comments ADD COLUMN author_user_id TEXT REFERENCES "user"(id) ON DELETE SET NULL;
        CREATE INDEX comments_author_user ON comments(author_user_id);
        ALTER TABLE runs ADD COLUMN created_by TEXT REFERENCES "user"(id) ON DELETE SET NULL;
        ALTER TABLE activity ADD COLUMN actor TEXT REFERENCES "user"(id) ON DELETE SET NULL;
        `,
    },
    {
        version: 4,
        sql: `
        -- Why the scheduler stopped retrying a task (null when it was never blocked).
        ALTER TABLE issues ADD COLUMN blocked_reason TEXT;
        ALTER TABLE issues ADD COLUMN blocked_at TEXT;
        `,
    },
    {
        version: 5,
        sql: `
        -- One live preview (dev server) per project. Logs live on disk; log_path points at them.
        CREATE TABLE previews (
            project     TEXT PRIMARY KEY REFERENCES projects(name) ON DELETE CASCADE ON UPDATE CASCADE,
            pid         INTEGER,
            port        INTEGER NOT NULL DEFAULT 0,
            command     TEXT NOT NULL DEFAULT '',
            url         TEXT NOT NULL DEFAULT '',
            cwd         TEXT,
            status      TEXT NOT NULL DEFAULT 'stopped',
            error       TEXT,
            log_path    TEXT NOT NULL DEFAULT '',
            started_at  TEXT,
            updated_at  TEXT NOT NULL
        );
        `,
    },
    {
        version: 6,
        sql: `
        -- Per-project chat: user/assistant messages, events and cost. Separate from task runs.
        CREATE TABLE chat_messages (
            id             INTEGER PRIMARY KEY,
            project        TEXT NOT NULL REFERENCES projects(name) ON DELETE CASCADE ON UPDATE CASCADE,
            role           TEXT NOT NULL CHECK (role IN ('user','assistant','system')),
            text           TEXT NOT NULL DEFAULT '',
            events         TEXT NOT NULL DEFAULT '[]',
            cost_usd       REAL NOT NULL DEFAULT 0,
            input_tokens   INTEGER NOT NULL DEFAULT 0,
            output_tokens  INTEGER NOT NULL DEFAULT 0,
            cache_tokens   INTEGER NOT NULL DEFAULT 0,
            runner         TEXT,
            model          TEXT,
            session_id     TEXT,
            status         TEXT NOT NULL DEFAULT 'done' CHECK (status IN ('done','running','failed','stopped')),
            error          TEXT,
            author         TEXT NOT NULL DEFAULT '',
            author_user_id TEXT REFERENCES "user"(id) ON DELETE SET NULL,
            created_at     TEXT NOT NULL,
            updated_at     TEXT NOT NULL
        );
        CREATE INDEX chat_messages_project ON chat_messages(project, id);

        -- One row per project: the runner session and the status of the active turn.
        CREATE TABLE chat_state (
            project     TEXT PRIMARY KEY REFERENCES projects(name) ON DELETE CASCADE ON UPDATE CASCADE,
            session_id  TEXT,
            status      TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle','running','failed')),
            runner      TEXT NOT NULL DEFAULT '',
            model       TEXT NOT NULL DEFAULT '',
            error       TEXT,
            updated_at  TEXT NOT NULL
        );
        `,
    },
    {
        version: 7,
        sql: `
        -- Named agents synced from .akoso/agents/<name>.md (and the legacy agents
        -- config as fallback). Issues may be assigned to an agent by name; paused
        -- is preserved across file syncs.
        CREATE TABLE agents (
            project      TEXT NOT NULL REFERENCES projects(name) ON DELETE CASCADE ON UPDATE CASCADE,
            name         TEXT NOT NULL,
            role         TEXT NOT NULL,
            runner       TEXT NOT NULL,
            model        TEXT NOT NULL DEFAULT '',
            skills       TEXT NOT NULL DEFAULT '[]',
            manager      TEXT,
            timeout_min  INTEGER NOT NULL DEFAULT 45,
            instructions TEXT NOT NULL DEFAULT '',
            paused       INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0,1)),
            source       TEXT NOT NULL DEFAULT 'file' CHECK (source IN ('file','config')),
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL,
            PRIMARY KEY (project, name)
        );
        CREATE INDEX agents_project_role ON agents(project, role);
        `,
    },
    {
        version: 8,
        disableForeignKeys: true,
        sql: `
        -- Agent attribution (T17): agents are not dashboard users, so created_by,
        -- updated_by and activity.actor hold a free-text name (agent, role or
        -- system label) as well as a user id. Rebuild the two tables to drop the
        -- REFERENCES "user"(id) foreign keys; children of issues keep pointing at
        -- the renamed table.
        CREATE TABLE issues_new (
            id          INTEGER PRIMARY KEY,
            project     TEXT NOT NULL REFERENCES projects(name) ON DELETE CASCADE ON UPDATE CASCADE,
            key         TEXT NOT NULL,
            title       TEXT NOT NULL,
            body        TEXT NOT NULL DEFAULT '',
            acceptance  TEXT NOT NULL DEFAULT '[]',
            status      TEXT NOT NULL DEFAULT 'todo' CHECK (status IN (${list(ISSUE_STATUSES)})),
            priority    INTEGER NOT NULL DEFAULT 2 CHECK (priority BETWEEN 0 AND 4),
            assignee    TEXT,
            parent_id   INTEGER REFERENCES issues(id) ON DELETE SET NULL,
            source      TEXT NOT NULL DEFAULT 'native',
            source_ref  TEXT,
            position    INTEGER NOT NULL DEFAULT 0,
            locked_by   TEXT,
            locked_at   TEXT,
            created_at  TEXT NOT NULL,
            updated_at  TEXT NOT NULL,
            closed_at   TEXT,
            source_state TEXT,
            created_by  TEXT,
            updated_by  TEXT,
            blocked_reason TEXT,
            blocked_at  TEXT,
            UNIQUE (project, key)
        );
        INSERT INTO issues_new (
            id, project, key, title, body, acceptance, status, priority, assignee, parent_id,
            source, source_ref, position, locked_by, locked_at, created_at, updated_at, closed_at,
            source_state, created_by, updated_by, blocked_reason, blocked_at
        )
        SELECT
            id, project, key, title, body, acceptance, status, priority, assignee, parent_id,
            source, source_ref, position, locked_by, locked_at, created_at, updated_at, closed_at,
            source_state, created_by, updated_by, blocked_reason, blocked_at
        FROM issues;
        DROP TABLE issues;
        ALTER TABLE issues_new RENAME TO issues;
        CREATE INDEX issues_project_status ON issues(project, status, position);
        CREATE INDEX issues_parent ON issues(parent_id);

        CREATE TABLE activity_new (
            id       INTEGER PRIMARY KEY,
            ts       TEXT NOT NULL,
            project  TEXT,
            task     TEXT,
            kind     TEXT NOT NULL,
            message  TEXT NOT NULL DEFAULT '',
            data     TEXT NOT NULL DEFAULT '{}',
            actor    TEXT
        );
        INSERT INTO activity_new (id, ts, project, task, kind, message, data, actor)
        SELECT id, ts, project, task, kind, message, data, actor FROM activity;
        DROP TABLE activity;
        ALTER TABLE activity_new RENAME TO activity;
        CREATE INDEX activity_ts ON activity(ts);
        CREATE INDEX activity_project_ts ON activity(project, ts);
        `,
    },
    {
        version: 9,
        sql: `
        -- Goals (T21): project-less rows are the mission; project goals hang
        -- under it (or under a parent goal in the same project). Issues link to
        -- a goal through issues.goal_id; deleting a goal leaves issues unlinked.
        CREATE TABLE goals (
            id          INTEGER PRIMARY KEY,
            project     TEXT REFERENCES projects(name) ON DELETE CASCADE ON UPDATE CASCADE,
            parent_id   INTEGER REFERENCES goals(id) ON DELETE SET NULL,
            title       TEXT NOT NULL,
            body        TEXT NOT NULL DEFAULT '',
            status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','done','cancelled')),
            owner_agent TEXT,
            created_by  TEXT,
            updated_by  TEXT,
            created_at  TEXT NOT NULL,
            updated_at  TEXT NOT NULL
        );
        CREATE INDEX goals_project ON goals(project);
        CREATE INDEX goals_parent ON goals(parent_id);

        ALTER TABLE issues ADD COLUMN goal_id INTEGER REFERENCES goals(id) ON DELETE SET NULL;
        CREATE INDEX issues_goal ON issues(goal_id);
        `,
    },
    {
        version: 10,
        sql: `
        -- Heartbeats (T23): named agents can wake every N minutes and/or on
        -- assigned, commented and approved events. Runtime wake markers live on
        -- the agent row so triggers do not re-fire across restarts.
        ALTER TABLE agents ADD COLUMN heartbeat_min INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE agents ADD COLUMN wake_triggers TEXT NOT NULL DEFAULT '[]';
        ALTER TABLE agents ADD COLUMN last_heartbeat_at TEXT;
        ALTER TABLE agents ADD COLUMN last_wake_at TEXT;
        ALTER TABLE agents ADD COLUMN last_comment_id INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE agents ADD COLUMN last_approval_id INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE agents ADD COLUMN last_assigned_ids TEXT NOT NULL DEFAULT '[]';

        -- Heartbeat runs are runs with kind 'heartbeat' and agent set to the
        -- named agent; they are not tied to a task (task is empty). Existing
        -- rows are task runs.
        ALTER TABLE runs ADD COLUMN kind TEXT NOT NULL DEFAULT 'task';
        ALTER TABLE runs ADD COLUMN agent TEXT;
        CREATE INDEX runs_kind_state ON runs(kind, state);
        CREATE INDEX runs_agent_kind ON runs(agent, kind, state);
        `,
    },
    {
        version: 11,
        sql: `
        -- Routines (T24): scheduled (5-field UTC cron) or webhook-triggered issue
        -- templates, scoped to a project. The webhook secret signs raw request
        -- bodies; last_run_at dedupes cron fires within one minute.
        CREATE TABLE routines (
            id             INTEGER PRIMARY KEY,
            project        TEXT NOT NULL REFERENCES projects(name) ON DELETE CASCADE ON UPDATE CASCADE,
            name           TEXT NOT NULL,
            cron           TEXT NOT NULL,
            webhook_secret TEXT NOT NULL,
            issue_template TEXT NOT NULL DEFAULT '{}',
            assignee       TEXT,
            enabled        INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
            last_run_at    TEXT,
            created_by     TEXT,
            updated_by     TEXT,
            created_at     TEXT NOT NULL,
            updated_at     TEXT NOT NULL,
            UNIQUE (project, name)
        );
        CREATE INDEX routines_project ON routines(project);
        CREATE INDEX routines_enabled ON routines(enabled);
        `,
    },
    {
        version: 12,
        sql: `
        -- Budgets (T25): a monthly USD cap for an agent (global by name),
        -- a project (by name) or a portfolio (key; 'default' today). Warned
        -- and exceeded periods (UTC YYYY-MM) make threshold notices once per
        -- month. Approvals of kind 'budget' record overrides for a period.
        CREATE TABLE budgets (
            id              INTEGER PRIMARY KEY,
            scope           TEXT NOT NULL CHECK (scope IN ('agent','project','portfolio')),
            target          TEXT NOT NULL,
            monthly_cap_usd REAL NOT NULL CHECK (monthly_cap_usd > 0),
            enabled         INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
            warned_period   TEXT,
            exceeded_period TEXT,
            created_by      TEXT,
            updated_by      TEXT,
            created_at      TEXT NOT NULL,
            updated_at      TEXT NOT NULL,
            UNIQUE (scope, target)
        );
        CREATE INDEX budgets_scope ON budgets(scope, enabled);
        `,
    },
    {
        version: 13,
        sql: `
        -- Config history (T28): one snapshot per config write (project config,
        -- agent files, global settings), with before→after unified diff and
        -- attribution. project is a loose name (like costs/activity/approvals)
        -- and NULL for global settings; renameProject updates it.
        CREATE TABLE config_history (
            id         INTEGER PRIMARY KEY,
            project    TEXT,
            target     TEXT NOT NULL CHECK (target IN ('config','agent','settings')),
            path       TEXT NOT NULL,
            snapshot   TEXT NOT NULL,
            previous   TEXT,
            diff       TEXT NOT NULL DEFAULT '',
            who        TEXT,
            action     TEXT NOT NULL DEFAULT '',
            message    TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL
        );
        CREATE INDEX config_history_project_created ON config_history(project, created_at);
        CREATE INDEX config_history_created ON config_history(created_at);
        `,
    },
    {
        version: 14,
        sql: `
        -- Stored runner sessions (T30): one row per project + agent + issue key.
        -- issue_key is '' for agent-wide sessions (heartbeats); SQLite treats NULL
        -- values as distinct in UNIQUE constraints, so the empty string keeps the
        -- uniqueness reliable. status marks a session failed after a resumed run
        -- did not work; freshness compares updated_at/last_used_at with the
        -- project's limits.session_max_age_min.
        CREATE TABLE agent_sessions (
            id           INTEGER PRIMARY KEY,
            project      TEXT NOT NULL REFERENCES projects(name) ON DELETE CASCADE ON UPDATE CASCADE,
            agent        TEXT NOT NULL,
            issue_key    TEXT NOT NULL DEFAULT '',
            runner       TEXT NOT NULL,
            model        TEXT NOT NULL DEFAULT '',
            session_id   TEXT NOT NULL,
            status       TEXT NOT NULL DEFAULT 'usable' CHECK (status IN ('usable','failed')),
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL,
            last_used_at TEXT,
            UNIQUE (project, agent, issue_key)
        );
        CREATE INDEX agent_sessions_project_agent ON agent_sessions(project, agent);
        `,
    },
    {
        version: 15,
        sql: `
        -- Per-project secrets (T32): encrypted with the key in <config>/secret.key.
        -- ciphertext holds base64(AES-GCM ciphertext + 16-byte auth tag) and iv
        -- holds the base64 12-byte nonce; values are never stored in plaintext.
        CREATE TABLE secrets (
            id         INTEGER PRIMARY KEY,
            project    TEXT NOT NULL REFERENCES projects(name) ON DELETE CASCADE ON UPDATE CASCADE,
            name       TEXT NOT NULL,
            ciphertext TEXT NOT NULL,
            iv         TEXT NOT NULL,
            created_by TEXT,
            updated_by TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            UNIQUE (project, name)
        );
        CREATE INDEX secrets_project ON secrets(project);
        `,
    },
    {
        version: 16,
        disableForeignKeys: true,
        sql: `
        -- Portfolios (T33): a group of projects with its own mission goal,
        -- budget and org chart. "default" is the built-in portfolio for projects
        -- that have not been assigned yet; it cannot be deleted.
        CREATE TABLE portfolios (
            id          TEXT PRIMARY KEY,
            name        TEXT NOT NULL UNIQUE,
            description TEXT NOT NULL DEFAULT '',
            created_by  TEXT,
            updated_by  TEXT,
            created_at  TEXT NOT NULL,
            updated_at  TEXT NOT NULL
        );
        INSERT INTO portfolios (id, name, description, created_at, updated_at)
        VALUES ('default', 'Default', 'Projects that have not been assigned to another portfolio', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

        -- Rebuild projects to add a NOT NULL portfolio_id foreign key with a
        -- default so existing registrations (and direct inserts in older tests)
        -- land in the default portfolio. Children still reference projects(name).
        CREATE TABLE projects_new (
            name         TEXT PRIMARY KEY,
            path         TEXT NOT NULL,
            mode         TEXT NOT NULL DEFAULT 'managed' CHECK (mode IN ('managed','track')),
            workspace_id TEXT REFERENCES organization(id) ON DELETE SET NULL,
            portfolio_id TEXT NOT NULL DEFAULT 'default' REFERENCES portfolios(id) ON DELETE RESTRICT,
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL
        );
        INSERT INTO projects_new (name, path, mode, workspace_id, portfolio_id, created_at, updated_at)
        SELECT name, path, mode, workspace_id, 'default', created_at, updated_at FROM projects;
        DROP TABLE projects;
        ALTER TABLE projects_new RENAME TO projects;
        CREATE INDEX projects_workspace_id ON projects(workspace_id);
        CREATE INDEX projects_portfolio_id ON projects(portfolio_id);

        -- Each portfolio owns one project-less mission goal. Existing missions
        -- belong to the default portfolio; project goals keep finding their
        -- mission through their project's portfolio.
        ALTER TABLE goals ADD COLUMN portfolio_id TEXT REFERENCES portfolios(id) ON DELETE SET NULL;
        UPDATE goals SET portfolio_id = 'default' WHERE project IS NULL;
        CREATE INDEX goals_portfolio ON goals(portfolio_id);
        CREATE UNIQUE INDEX goals_portfolio_mission ON goals(portfolio_id) WHERE project IS NULL AND portfolio_id IS NOT NULL;
        `,
    },
    {
        version: 17,
        sql: `
        -- Full-text search (T34): FTS5 tables for issues, runs, comments and
        -- agents, kept in sync by triggers and backfilled from existing rows.
        -- Row ids match the source row ids so search hits join straight back.
        CREATE VIRTUAL TABLE issues_fts USING fts5(
            project UNINDEXED,
            key,
            title,
            body,
            acceptance,
            labels,
            tokenize = 'unicode61 remove_diacritics 2'
        );
        INSERT INTO issues_fts (rowid, project, key, title, body, acceptance, labels)
        SELECT i.id, i.project, i.key, i.title, i.body, i.acceptance,
            COALESCE((SELECT group_concat(label, ' ') FROM issue_labels l WHERE l.issue_id = i.id), '')
        FROM issues i;

        CREATE TRIGGER issues_fts_ai AFTER INSERT ON issues BEGIN
            INSERT INTO issues_fts (rowid, project, key, title, body, acceptance, labels)
            VALUES (
                new.id, new.project, new.key, new.title, new.body, new.acceptance,
                COALESCE((SELECT group_concat(label, ' ') FROM issue_labels l WHERE l.issue_id = new.id), '')
            );
        END;
        CREATE TRIGGER issues_fts_ad AFTER DELETE ON issues BEGIN
            DELETE FROM issues_fts WHERE rowid = old.id;
            DELETE FROM comments_fts WHERE issue_id = old.id;
        END;
        CREATE TRIGGER issues_fts_au AFTER UPDATE OF project, key, title, body, acceptance ON issues BEGIN
            DELETE FROM issues_fts WHERE rowid = old.id;
            INSERT INTO issues_fts (rowid, project, key, title, body, acceptance, labels)
            VALUES (
                new.id, new.project, new.key, new.title, new.body, new.acceptance,
                COALESCE((SELECT group_concat(label, ' ') FROM issue_labels l WHERE l.issue_id = new.id), '')
            );
        END;
        CREATE TRIGGER issue_labels_fts_ai AFTER INSERT ON issue_labels BEGIN
            UPDATE issues_fts SET labels = COALESCE((SELECT group_concat(label, ' ') FROM issue_labels l WHERE l.issue_id = new.issue_id), '')
            WHERE rowid = new.issue_id;
        END;
        CREATE TRIGGER issue_labels_fts_ad AFTER DELETE ON issue_labels BEGIN
            UPDATE issues_fts SET labels = COALESCE((SELECT group_concat(label, ' ') FROM issue_labels l WHERE l.issue_id = old.issue_id), '')
            WHERE rowid = old.issue_id;
        END;

        CREATE VIRTUAL TABLE runs_fts USING fts5(
            project UNINDEXED,
            task,
            title,
            state,
            kind,
            agent,
            step,
            branch,
            error,
            data,
            tokenize = 'unicode61 remove_diacritics 2'
        );
        INSERT INTO runs_fts (rowid, project, task, title, state, kind, agent, step, branch, error, data)
        SELECT r.id, r.project, r.task,
            CASE WHEN json_valid(r.data) THEN COALESCE(json_extract(r.data, '$.title'), '') ELSE '' END,
            r.state, r.kind, COALESCE(r.agent, ''), COALESCE(r.step, ''), COALESCE(r.branch, ''),
            CASE WHEN json_valid(r.data) THEN COALESCE(json_extract(r.data, '$.error'), json_extract(r.data, '$.question'), '') ELSE '' END,
            r.data
        FROM runs r;

        CREATE TRIGGER runs_fts_ai AFTER INSERT ON runs BEGIN
            INSERT INTO runs_fts (rowid, project, task, title, state, kind, agent, step, branch, error, data)
            VALUES (
                new.id, new.project, new.task,
                CASE WHEN json_valid(new.data) THEN COALESCE(json_extract(new.data, '$.title'), '') ELSE '' END,
                new.state, new.kind, COALESCE(new.agent, ''), COALESCE(new.step, ''), COALESCE(new.branch, ''),
                CASE WHEN json_valid(new.data) THEN COALESCE(json_extract(new.data, '$.error'), json_extract(new.data, '$.question'), '') ELSE '' END,
                new.data
            );
        END;
        CREATE TRIGGER runs_fts_ad AFTER DELETE ON runs BEGIN
            DELETE FROM runs_fts WHERE rowid = old.id;
        END;
        CREATE TRIGGER runs_fts_au AFTER UPDATE OF project, task, state, kind, agent, step, branch, data ON runs BEGIN
            DELETE FROM runs_fts WHERE rowid = old.id;
            INSERT INTO runs_fts (rowid, project, task, title, state, kind, agent, step, branch, error, data)
            VALUES (
                new.id, new.project, new.task,
                CASE WHEN json_valid(new.data) THEN COALESCE(json_extract(new.data, '$.title'), '') ELSE '' END,
                new.state, new.kind, COALESCE(new.agent, ''), COALESCE(new.step, ''), COALESCE(new.branch, ''),
                CASE WHEN json_valid(new.data) THEN COALESCE(json_extract(new.data, '$.error'), json_extract(new.data, '$.question'), '') ELSE '' END,
                new.data
            );
        END;

        CREATE VIRTUAL TABLE comments_fts USING fts5(
            project UNINDEXED,
            issue_id UNINDEXED,
            issue_key,
            issue_title,
            author,
            body,
            tokenize = 'unicode61 remove_diacritics 2'
        );
        INSERT INTO comments_fts (rowid, project, issue_id, issue_key, issue_title, author, body)
        SELECT c.id, i.project, i.id, i.key, i.title, c.author, c.body
        FROM comments c JOIN issues i ON i.id = c.issue_id;

        CREATE TRIGGER comments_fts_ai AFTER INSERT ON comments BEGIN
            INSERT INTO comments_fts (rowid, project, issue_id, issue_key, issue_title, author, body)
            SELECT new.id, i.project, i.id, i.key, i.title, new.author, new.body
            FROM issues i WHERE i.id = new.issue_id;
        END;
        CREATE TRIGGER comments_fts_ad AFTER DELETE ON comments BEGIN
            DELETE FROM comments_fts WHERE rowid = old.id;
        END;
        CREATE TRIGGER comments_fts_au AFTER UPDATE OF issue_id, author, body ON comments BEGIN
            DELETE FROM comments_fts WHERE rowid = old.id;
            INSERT INTO comments_fts (rowid, project, issue_id, issue_key, issue_title, author, body)
            SELECT new.id, i.project, i.id, i.key, i.title, new.author, new.body
            FROM issues i WHERE i.id = new.issue_id;
        END;
        CREATE TRIGGER issues_comments_fts_au AFTER UPDATE OF project, key, title ON issues BEGIN
            UPDATE comments_fts
            SET project = new.project, issue_key = new.key, issue_title = new.title
            WHERE issue_id = new.id;
        END;

        CREATE VIRTUAL TABLE agents_fts USING fts5(
            project UNINDEXED,
            name,
            role,
            manager,
            skills,
            instructions,
            runner UNINDEXED,
            model UNINDEXED,
            tokenize = 'unicode61 remove_diacritics 2'
        );
        INSERT INTO agents_fts (rowid, project, name, role, manager, skills, instructions, runner, model)
        SELECT a.rowid, a.project, a.name, a.role, COALESCE(a.manager, ''), a.skills, a.instructions, a.runner, a.model
        FROM agents a;

        CREATE TRIGGER agents_fts_ai AFTER INSERT ON agents BEGIN
            INSERT INTO agents_fts (rowid, project, name, role, manager, skills, instructions, runner, model)
            VALUES (new.rowid, new.project, new.name, new.role, COALESCE(new.manager, ''), new.skills, new.instructions, new.runner, new.model);
        END;
        CREATE TRIGGER agents_fts_ad AFTER DELETE ON agents BEGIN
            DELETE FROM agents_fts WHERE rowid = old.rowid;
        END;
        CREATE TRIGGER agents_fts_au AFTER UPDATE OF project, name, role, manager, skills, instructions, runner, model ON agents BEGIN
            DELETE FROM agents_fts WHERE rowid = old.rowid;
            INSERT INTO agents_fts (rowid, project, name, role, manager, skills, instructions, runner, model)
            VALUES (new.rowid, new.project, new.name, new.role, COALESCE(new.manager, ''), new.skills, new.instructions, new.runner, new.model);
        END;

        -- Project deletes cascade to children; clean any rows left behind, and
        -- guard against FTS rowid reuse if a project is registered again.
        CREATE TRIGGER projects_fts_ad AFTER DELETE ON projects BEGIN
            DELETE FROM issues_fts WHERE project = old.name;
            DELETE FROM runs_fts WHERE project = old.name;
            DELETE FROM comments_fts WHERE project = old.name;
            DELETE FROM agents_fts WHERE project = old.name;
        END;
        `,
    },
    {
        version: 18,
        sql: `
        -- Per-agent MCP servers (T38): JSON object mapping server name to
        -- { command, args, env } with optional \${secret:NAME} references.
        ALTER TABLE agents ADD COLUMN mcp TEXT NOT NULL DEFAULT '{}';
        `,
    },
];

export const SCHEMA_VERSION = MIGRATIONS.at(-1)?.version ?? 0;
