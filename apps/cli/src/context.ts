/** Shared setup for commands: the adapter registry and the database. */

import { ConfigError, getProject, loadProject, projectForPath, type ResolvedProject } from '@akoso/config';
import { Registry } from '@akoso/core';
import { type Database, openDb } from '@akoso/db';
import claudeRunner from '@akoso/runner-claude';
import mockRunner from '@akoso/runner-mock';
import opencodeRunner from '@akoso/runner-opencode';
import filesSource from '@akoso/source-files';
import githubSource from '@akoso/source-github';
import markdownSource from '@akoso/source-markdown';

/** Built-in adapters, registered exactly like plugin-provided ones. */
export function builtins(): Registry {
    const registry = new Registry();
    registry.registerRunner(claudeRunner);
    registry.registerRunner(opencodeRunner);
    registry.registerRunner(mockRunner);
    registry.registerSource(markdownSource);
    registry.registerSource(filesSource);
    registry.registerSource(githubSource);
    return registry;
}

/** A user-facing failure: printed without a stack trace. */
export class UsageError extends Error {
    constructor(
        message: string,
        readonly code = 2
    ) {
        super(message);
        this.name = 'UsageError';
    }
}

export function withDatabase<T>(fn: (db: Database) => T): T {
    const db = openDb();
    let result: T;
    try {
        result = fn(db);
    } catch (error) {
        db.close();
        throw error;
    }
    if (result instanceof Promise) return result.finally(() => db.close()) as T;
    db.close();
    return result;
}

/** Resolve a project by name, or by the current directory when no name is given. */
export function resolveProject(db: Database, name?: string): ResolvedProject {
    if (name) {
        const row = getProject(db, name);
        if (!row) throw new UsageError(`unknown project: ${name}. Try \`akoso projects\` or \`akoso add <path>\`.`);
        return loadProject(row.path);
    }
    const row = projectForPath(db, process.cwd());
    if (!row) {
        throw new UsageError('No project given and the current directory is not registered. Try `akoso init`.');
    }
    return loadProject(row.path);
}

export { ConfigError };
