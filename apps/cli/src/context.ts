/** Shared setup for commands: the adapter registry and the database. */

import { ConfigError, getProject, loadProject, projectForPath, type ResolvedProject } from '@alakoso/config';
import { Registry } from '@alakoso/core';
import { type Database, openDb } from '@alakoso/db';
import claudeRunner from '@alakoso/runner-claude';
import mockRunner from '@alakoso/runner-mock';
import opencodeRunner from '@alakoso/runner-opencode';
import filesSource from '@alakoso/source-files';
import githubSource from '@alakoso/source-github';
import markdownSource from '@alakoso/source-markdown';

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
        if (!row) throw new UsageError(`unknown project: ${name}. Try \`alakoso projects\` or \`alakoso add <path>\`.`);
        return loadProject(row.path);
    }
    const row = projectForPath(db, process.cwd());
    if (!row) {
        throw new UsageError('No project given and the current directory is not registered. Try `alakoso init`.');
    }
    return loadProject(row.path);
}

export { ConfigError };
