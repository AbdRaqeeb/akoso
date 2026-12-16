/** Shared setup for commands: the adapter registry and the database. */

import {
    getProject,
    loadProject,
    type PluginConfig,
    type PluginEntry,
    projectForPath,
    type ResolvedProject,
} from '@akoso/config';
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
    return registry;
}

export interface ConfiguredPluginFailure {
    spec: { use: string; options?: Record<string, unknown> };
    error: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Load the plugins listed in config. String entries and `{ use, options }` objects
 * are both accepted. The example plugin is registered from the static import so
 * the compiled executable includes it, but only when configured.
 */
export async function loadConfiguredPlugins(
    registry: Registry,
    specs: readonly (PluginEntry | unknown)[] | undefined,
    baseDir: string = process.cwd()
): Promise<ConfiguredPluginFailure[]> {
    const failures: ConfiguredPluginFailure[] = [];
    for (const raw of specs ?? []) {
        let use: string;
        let options: Record<string, unknown> | undefined;
        if (typeof raw === 'string') {
            use = raw.trim();
            if (!use) {
                failures.push({
                    spec: { use: '' },
                    error: 'plugin entry must be a non-empty package name or path',
                });
                continue;
            }
        } else if (isPlainRecord(raw)) {
            let unknownField = false;
            for (const key of Object.keys(raw)) {
                if (key !== 'use' && key !== 'options') {
                    failures.push({
                        spec: { use: typeof raw.use === 'string' ? raw.use : '' },
                        error: `unknown field "${key}" (allowed: use, options)`,
                    });
                    unknownField = true;
                }
            }
            if (unknownField) continue;
            if (typeof raw.use !== 'string' || !raw.use.trim()) {
                failures.push({ spec: { use: '' }, error: 'plugin entry needs a non-empty "use" name or path' });
                continue;
            }
            use = raw.use.trim();
            if (raw.options !== undefined) {
                if (!isPlainRecord(raw.options)) {
                    failures.push({ spec: { use }, error: 'plugin options must be an object' });
                    continue;
                }
                options = raw.options;
            }
        } else {
            failures.push({
                spec: { use: String(raw ?? '') },
                error: 'plugin entry must be a package name or { use, options } object',
            });
            continue;
        }
        if (use === '@akoso/plugin-example') {
            try {
                await registry.use(examplePlugin, options ?? {}, '@akoso/plugin-example');
            } catch (error) {
                failures.push({
                    spec: { use, ...(options ? { options } : {}) },
                    error: error instanceof Error ? error.message : String(error),
                });
            }
            continue;
        }
        const spec: PluginConfig = { use, ...(options ? { options } : {}) };
        failures.push(...(await registry.load([spec], baseDir)));
    }
    return failures;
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
