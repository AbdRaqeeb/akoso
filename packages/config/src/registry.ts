/** Registered projects live in the database's `projects` table. */

import { existsSync } from 'node:fs';
import { basename, join, sep } from 'node:path';
import { type Database, writeTx } from '@akoso/db';
import { appError, nowIso, realPath } from '@akoso/shared';

export type ProjectMode = 'managed' | 'track';

export interface ProjectRow {
    name: string;
    path: string;
    mode: ProjectMode;
    workspace_id: string | null;
    portfolio_id: string;
    created_at: string;
    updated_at: string;
}

/** A config or project registration the person can fix. */
export function configError(message: string) {
    return appError('config/invalid', message);
}

export function assertGitRepo(repo: string): void {
    if (!existsSync(repo)) throw configError(`not a directory: ${repo}`);
    if (!existsSync(join(repo, '.git'))) {
        throw configError(
            `${repo} is not a git repository. Akoso isolates every task in a git worktree, so the project must be one.\nRun: git -C ${repo} init`
        );
    }
}

export const listProjects = (db: Database): ProjectRow[] =>
    db.query('SELECT * FROM projects ORDER BY name').all() as ProjectRow[];

export const getProject = (db: Database, name: string): ProjectRow | null =>
    (db.query('SELECT * FROM projects WHERE name = ?').get(name) as ProjectRow | null) ?? null;

/**
 * Register a repo under `name` (default: folder name). A different name that
 * already points at the same path is replaced, so renaming works.
 */
export function registerProject(db: Database, path: string, name?: string, mode: ProjectMode = 'managed'): ProjectRow {
    // Real paths, so a repo reached through a symlink is still the same project.
    const repo = realPath(path);
    assertGitRepo(repo);
    const project = name || basename(repo);
    if (!/^[A-Za-z0-9._-]+$/.test(project)) {
        throw configError(`invalid project name "${project}": use letters, digits, . _ -`);
    }
    const now = nowIso();
    writeTx(db, () => {
        const owner = getProject(db, project);
        if (owner && owner.path !== repo) {
            throw configError(`project "${project}" is already registered at ${owner.path}; pick another --name`);
        }
        const stale = db.query('SELECT name FROM projects WHERE path = ? AND name <> ?').all(repo, project) as {
            name: string;
        }[];
        for (const row of stale) {
            // Rename keeps the project's issues and runs (ON UPDATE CASCADE).
            db.run('UPDATE projects SET name = ?, updated_at = ? WHERE name = ?', [project, now, row.name]);
        }
        db.run(
            `INSERT INTO projects (name, path, mode, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(name) DO UPDATE SET path = excluded.path, mode = excluded.mode, updated_at = excluded.updated_at`,
            [project, repo, mode, now, now]
        );
    });
    return getProject(db, project) as ProjectRow;
}

export function unregisterProject(db: Database, name: string): boolean {
    return db.run('DELETE FROM projects WHERE name = ?', [name]).changes > 0;
}

/** The registered project containing `cwd`, deepest first. */
export function projectForPath(db: Database, cwd: string): ProjectRow | null {
    const here = realPath(cwd);
    const matches = listProjects(db).filter((p) => here === p.path || here.startsWith(p.path + sep));
    return matches.sort((a, b) => b.path.length - a.path.length)[0] ?? null;
}
