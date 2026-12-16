/** Everything that can be plugged in: runners, task sources, plugins and the event bus. */

import type { RunnerAdapter, TaskSourceAdapter } from '@akoso/adapter-sdk';
import {
    isSafePluginId,
    type Plugin,
    type PluginLogger,
    pluginApiVersionError,
    validatePluginPanels,
} from '@akoso/plugin-sdk';
import { logger } from '@akoso/shared';
import { newEventBus } from './events';
import type {
    LoadedPlugin,
    LoadedPluginPanel,
    LoadedPluginRoute,
    PluginLoggerFactory,
    PluginSpec,
    Registry,
} from './types/registry';

const consoleLogger = (prefix: string): PluginLogger => ({
    info: (m) => logger.info({ prefix }, m),
    warn: (m) => logger.warn({ prefix }, m),
    error: (m) => logger.error({ prefix }, m),
});

function isThenable(value: unknown): value is PromiseLike<unknown> {
    return (
        value !== null &&
        (typeof value === 'object' || typeof value === 'function') &&
        typeof (value as { then?: unknown }).then === 'function'
    );
}

function validatePlugin(plugin: Plugin): void {
    if (!plugin || typeof plugin !== 'object') {
        throw new Error('plugin must be an object made with definePlugin()');
    }
    const versionError = pluginApiVersionError(plugin);
    if (versionError) throw new Error(versionError);
    if (!isSafePluginId(plugin.id)) {
        throw new Error(
            `plugin ${typeof plugin.id === 'string' && plugin.id ? plugin.id : '(unknown)'} needs an id matching /^[a-z0-9][a-z0-9_-]*$/`
        );
    }
    if (plugin.name !== undefined && (typeof plugin.name !== 'string' || !plugin.name.trim())) {
        throw new Error(`plugin ${plugin.id} name must be a non-empty string when provided`);
    }
    if (typeof plugin.version !== 'string' || !plugin.version.trim()) {
        throw new Error(`plugin ${plugin.id} needs a non-empty version string`);
    }
    if (plugin.setup !== undefined && typeof plugin.setup !== 'function') {
        throw new Error(`plugin ${plugin.id} setup must be a function when provided`);
    }
    if (plugin.routes !== undefined && typeof plugin.routes !== 'function') {
        throw new Error(`plugin ${plugin.id} routes must be a function when provided`);
    }
}

/**
 * Build the adapter/plugin registry. Built-in adapters are registered the same
 * way as third-party ones, so core never special-cases Claude or OpenCode.
 */
export function newRegistry(log: PluginLoggerFactory = consoleLogger): Registry {
    const runners = new Map<string, RunnerAdapter>();
    const sources = new Map<string, TaskSourceAdapter>();
    const plugins: LoadedPlugin[] = [];
    let loaded: Plugin[] = [];
    const bus = newEventBus((error, event) =>
        log('events').error(`handler for ${event.type} failed: ${String(error)}`)
    );

    function registerRunner(adapter: RunnerAdapter): void {
        if (runners.has(adapter.id)) throw new Error(`runner "${adapter.id}" is already registered`);
        runners.set(adapter.id, adapter);
    }

    function registerSource(adapter: TaskSourceAdapter): void {
        if (sources.has(adapter.id)) throw new Error(`task source "${adapter.id}" is already registered`);
        sources.set(adapter.id, adapter);
    }

    function runner(id: string): RunnerAdapter {
        const adapter = runners.get(id);
        if (!adapter) {
            const known = [...runners.keys()].join(', ') || 'none';
            throw new Error(`unknown runner "${id}" (registered: ${known})`);
        }
        return adapter;
    }

    function source(id: string): TaskSourceAdapter {
        const adapter = sources.get(id);
        if (!adapter) {
            const known = [...sources.keys()].join(', ') || 'none';
            throw new Error(`unknown task source "${id}" (registered: ${known})`);
        }
        return adapter;
    }

    async function use(plugin: Plugin, options: Record<string, unknown> = {}, sourceName = plugin.id): Promise<void> {
        validatePlugin(plugin);
        const panels = validatePluginPanels(plugin.id, plugin.panels);
        if (plugins.some((p) => p.id === plugin.id)) throw new Error(`plugin ${plugin.id} is loaded twice`);
        const setup = plugin.setup;
        if (setup) {
            const result = setup({
                options,
                log: log(plugin.id),
                on: (type, handler) => bus.on(type, handler),
                registerRunner: (a) => registerRunner(a),
                registerSource: (a) => registerSource(a),
            });
            if (isThenable(result)) await result;
        }
        loaded.push(plugin);
        plugins.push({
            id: plugin.id,
            name: plugin.name?.trim() || plugin.id,
            version: plugin.version,
            apiVersion: plugin.apiVersion,
            source: sourceName,
            panels,
        });
    }

    async function load(
        specs: PluginSpec[],
        baseDir: string = process.cwd()
    ): Promise<{ spec: PluginSpec; error: string }[]> {
        const failures: { spec: PluginSpec; error: string }[] = [];
        for (const spec of specs) {
            try {
                const target = /^[./~]|^[A-Za-z]:[\\/]/.test(spec.use) ? Bun.resolveSync(spec.use, baseDir) : spec.use;
                const mod = (await import(target)) as { default?: unknown };
                if (!mod.default || (typeof mod.default !== 'object' && typeof mod.default !== 'function')) {
                    throw new Error('module has no default export made with definePlugin()');
                }
                await use(mod.default as Plugin, spec.options ?? {}, spec.use);
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                log(spec.use).error(message);
                failures.push({ spec, error: message });
            }
        }
        return failures;
    }

    function panels(): LoadedPluginPanel[] {
        return plugins.flatMap((plugin) =>
            plugin.panels.map((panel) => ({
                ...panel,
                pluginId: plugin.id,
                pluginName: plugin.name,
            }))
        );
    }

    function pluginRoutes(): LoadedPluginRoute[] {
        const routes: LoadedPluginRoute[] = [];
        for (const plugin of loaded) {
            if (typeof plugin.routes === 'function') routes.push({ id: plugin.id, routes: plugin.routes });
        }
        return routes;
    }

    async function dispose(): Promise<void> {
        for (const plugin of loaded.reverse()) await plugin.dispose?.();
        loaded = [];
    }

    return {
        runners,
        sources,
        plugins,
        bus,
        registerRunner,
        registerSource,
        runner,
        source,
        use,
        load,
        panels,
        pluginRoutes,
        dispose,
    };
}
