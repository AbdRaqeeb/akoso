/**
 * Plugins extend Akoso without changing core: add runners and task
 * sources, react to events (notify Slack on a merge, open a PR, post costs),
 * serve HTTP routes and contribute dashboard panels.
 *
 * A plugin is a module whose default export is `definePlugin({...})`. List it
 * in the config `plugins` array as a package name or a file path.
 */

import type { RunnerAdapter, TaskSourceAdapter } from '@akoso/adapter-sdk';
import type { EventOf, EventType } from './events';
import type { PluginPanel } from './panels';
import type { PluginRouter, PluginServer } from './routes';

export const PLUGIN_API_VERSION = 2;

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
    /** Stable lowercase id used for `/api/plugins/<id>/` and panel ownership. */
    id: string;
    /** Display name; defaults to the id when omitted. */
    name?: string;
    version: string;
    /** Must equal PLUGIN_API_VERSION; checked when the registry loads the plugin. */
    apiVersion: number;
    /** Dashboard panels rendered as sandboxed iframes served by this plugin's routes. */
    panels?: PluginPanel[];
    /** Register HTTP routes under `/api/plugins/<id>/` using the plugin's router. */
    routes?(router: PluginRouter, server: PluginServer): void | Promise<void>;
    setup?(ctx: PluginContext): void | Promise<void>;
    dispose?(): void | Promise<void>;
}

export function definePlugin(spec: Omit<Plugin, 'apiVersion'> & { apiVersion?: number }): Plugin {
    return { ...spec, apiVersion: spec.apiVersion ?? PLUGIN_API_VERSION };
}

/** Clear reason the plugin's API version cannot be loaded, or null when it matches exactly. */
export function pluginApiVersionError(plugin: { id?: unknown; name?: unknown; apiVersion?: unknown }): string | null {
    const id = typeof plugin.id === 'string' && plugin.id.trim() ? plugin.id.trim() : '';
    const name = typeof plugin.name === 'string' && plugin.name.trim() ? plugin.name.trim() : '';
    const label = id || name || 'plugin';
    if (plugin.apiVersion === undefined || plugin.apiVersion === null) {
        return `plugin ${label} does not declare apiVersion; expected plugin API v${PLUGIN_API_VERSION}`;
    }
    if (
        typeof plugin.apiVersion !== 'number' ||
        !Number.isInteger(plugin.apiVersion) ||
        plugin.apiVersion !== PLUGIN_API_VERSION
    ) {
        return `plugin ${label} is built for plugin API v${String(plugin.apiVersion)}; this Akoso supports plugin API v${PLUGIN_API_VERSION}`;
    }
    return null;
}
