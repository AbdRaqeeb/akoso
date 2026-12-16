/**
 * Rename a registered project: the database rows, the run folders and the
 * repo's own config file, all under the new name, without losing history.
 */
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type Database, writeTx } from '@akoso/db';
import { dataDir, nowIso } from '@akoso/shared';
import type { ConfigWriteOptions } from './history';
import { commitConfig, loadProject, setConfigKey } from './project';
import { configError, getProject, type ProjectRow } from './registry';

const NAME = /^[A-Za-z0-9._-]+$/;

/** Tables that carry a project name without a foreign key, so the cascade does not reach them. */
const LOOSE_TABLES = ['costs', 'activity', 'approvals', 'config_history'];

function tableExists(db: Database, table: string): boolean {
    return Boolean(db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
}

function isEmptyDir(path: string): boolean {
    return !existsSync(path) || readdirSync(path).length === 0;
}

export interface RenameResult {
    project: ProjectRow;
    /** True when the repo's config file was rewritten and committed. */
    configCommitted: boolean;
}

/**
 * Rename `from` to `to`. Refuses while a run is unfinished or a task still has a
 * worktree, because both hold paths under the old name.
 */
export function renameProject(db: Database, from: string, to: string, options?: ConfigWriteOptions): RenameResult {
    if (!NAME.test(to)) throw configError(`invalid project name "${to}": use letters, digits, . _ -`);
    const current = getProject(db, from);
    if (!current) throw configError(`no project called "${from}"`);
    if (from === to) return { project: current, configCommitted: false };
    if (getProject(db, to)) throw configError(`a project called "${to}" already exists`);

    const unfinished = db.query('SELECT task FROM runs WHERE project = ? AND finished_at IS NULL').all(from) as {
        task: string;
    }[];
    if (unfinished.length) {
        const tasks = [...new Set(unfinished.map((r) => r.task))].join(', ');
        throw configError(`${from} has unfinished runs (${tasks}); let them finish or stop them first`);
    }

    const config = current.mode === 'managed' && existsSync(current.path) ? loadProject(current.path) : undefined;
    const oldWorktrees = config?.worktree_root ?? join(dataDir(), 'worktrees', from);
    if (!isEmptyDir(oldWorktrees)) {
        throw configError(
            `${from} still has task worktrees in ${oldWorktrees}; merge or clean those tasks first (akoso clean <task>)`
        );
    }

    const oldRuns = join(dataDir(), 'runs', from);
    const newRuns = join(dataDir(), 'runs', to);
    const sep = oldRuns.includes('\\') ? '\\' : '/';
    writeTx(db, () => {
        // issues and runs follow through ON UPDATE CASCADE.
        db.run('UPDATE projects SET name = ?, updated_at = ? WHERE name = ?', [to, nowIso(), from]);
        for (const table of LOOSE_TABLES) {
            if (tableExists(db, table)) db.run(`UPDATE ${table} SET project = ? WHERE project = ?`, [to, from]);
        }
        db.run(
            'UPDATE runs SET artifact_dir = ? || substr(artifact_dir, ?) WHERE project = ? AND artifact_dir LIKE ?',
            [newRuns + sep, oldRuns.length + 2, to, `${oldRuns}${sep}%`]
        );
    });

    if (existsSync(oldRuns)) {
        if (existsSync(newRuns)) throw configError(`${newRuns} already exists; move it aside and retry`);
        mkdirSync(dirname(newRuns), { recursive: true });
        renameSync(oldRuns, newRuns);
    }
    if (existsSync(oldWorktrees)) rmSync(oldWorktrees, { recursive: true, force: true });

    let configCommitted = false;
    if (config) {
        setConfigKey(current.path, 'project', to, options);
        configCommitted = commitConfig(current.path);
    }
    return { project: getProject(db, to) as ProjectRow, configCommitted };
}
