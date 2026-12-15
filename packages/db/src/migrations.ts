/**
 * Numbered schema changes, applied in order. Never edit a migration that has
 * shipped: add a new one instead.
 */

export interface Migration {
    version: number;
    sql: string;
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
];

export const SCHEMA_VERSION = MIGRATIONS.at(-1)?.version ?? 0;
