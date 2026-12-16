/** Shared setup for commands: the adapter registry and the database. */

import { getProject, loadProject, projectForPath, type ResolvedProject } from '@akoso/config';
import { newRegistry, type Registry } from '@akoso/core';
import { type Database, openDb } from '@akoso/db';
import examplePlugin from '@akoso/plugin-example';
import claudeRunner from '@akoso/runner-claude';
import codexRunner from '@akoso/runner-codex';
import cursorRunner from '@akoso/runner-cursor';
import geminiRunner from '@akoso/runner-gemini';
import httpRunner from '@akoso/runner-http';
import mockRunner from '@akoso/runner-mock';
import opencodeRunner from '@akoso/runner-opencode';
import processRunner from '@akoso/runner-process';
import { type AppError, appError, isAppError } from '@akoso/shared';
import filesSource from '@akoso/source-files';
import githubSource from '@akoso/source-github';
import markdownSource from '@akoso/source-markdown';

/** Built-in adapters, registered exactly like plugin-provided ones. */
export function builtins(): Registry {
    const registry = newRegistry();
    registry.registerRunner(claudeRunner);
    registry.registerRunner(opencodeRunner);
    registry.registerRunner(codexRunner);
    registry.registerRunner(geminiRunner);
    registry.registerRunner(cursorRunner);
    registry.registerRunner(processRunner);
    registry.registerRunner(httpRunner);
    registry.registerRunner(mockRunner);
    registry.registerSource(markdownSource);
    registry.registerSource(filesSource);
    registry.registerSource(githubSource);
    // Statically imported so the compiled single executable includes the example panel/routes.
    void registry.use(examplePlugin, {}, '@akoso/plugin-example');
    return registry;
}

/** A user-facing failure: printed without a stack trace. */
export function usageError(message: string, exitCode = 2): AppError {
    return appError('cli/usage', message, { exitCode });
}

export function usageExitCode(error: unknown): number {
    if (!isAppError(error, 'cli/usage')) return 2;
    const extra = error.extra as { exitCode?: unknown } | undefined;
    return typeof extra?.exitCode === 'number' ? extra.exitCode : 2;
}

export function withDatabase<T>(fn: (db: Database) => T): T {
    const db = openDb();
    let result: T;
    try {
        result = fn(db);
    } catch (error) {
        db.close(true);
        throw error;
    }
    if (result instanceof Promise) return result.finally(() => db.close(true)) as T;
    db.close(true);
    return result;
}

/** Resolve a project by name, or by the current directory when no name is given. */
export function resolveProject(db: Database, name?: string): ResolvedProject {
    if (name) {
        const row = getProject(db, name);
        if (!row) throw usageError(`unknown project: ${name}. Try \`akoso projects\` or \`akoso add <path>\`.`);
        return loadProject(row.path);
    }
    const row = projectForPath(db, process.cwd());
    if (!row) {
        throw usageError('No project given and the current directory is not registered. Try `akoso init`.');
    }
    return loadProject(row.path);
}
