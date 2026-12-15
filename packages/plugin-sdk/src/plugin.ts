/**
 * Plugins extend Alákòóso without changing core: add runners and task
 * sources, react to events (notify Slack on a merge, open a PR, post costs),
 * and later add dashboard panels and HTTP routes.
 *
 * A plugin is a module whose default export is `definePlugin({...})`. List it
 * in the config `plugins` array as a package name or a file path.
 */

import type { RunnerAdapter, TaskSourceAdapter } from '@alakoso/adapter-sdk';
import type { EventOf, EventType } from './events';

export const PLUGIN_API_VERSION = 1;

export interface PluginLogger {
    info(message: string): void;
    warn(message: string): void;
    error(message: string): void;
}

export interface PluginContext {
    /** The plugin's own settings from the config. */
    options: Record<string, unknown>;
    log: PluginLogger;
    /** Subscribe to an event. Returns a function that unsubscribes. Errors in handlers are logged, never fatal. */
    on<T extends EventType>(type: T, handler: (event: EventOf<T>) => void | Promise<void>): () => void;
    registerRunner(adapter: RunnerAdapter): void;
    registerSource(adapter: TaskSourceAdapter): void;
}

export interface Plugin {
    name: string;
    version: string;
    /** The PLUGIN_API_VERSION the plugin was written for. */
    apiVersion: number;
    setup(ctx: PluginContext): void | Promise<void>;
    dispose?(): void | Promise<void>;
}

export function definePlugin(spec: Omit<Plugin, 'apiVersion'> & { apiVersion?: number }): Plugin {
    return { apiVersion: PLUGIN_API_VERSION, ...spec };
}
