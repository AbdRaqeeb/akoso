/** Everything that can be plugged in: runners, task sources, plugins and the event bus. */

import type { RunnerAdapter, TaskSourceAdapter } from '@akoso/adapter-sdk';
import { PLUGIN_API_VERSION, type Plugin, type PluginLogger } from '@akoso/plugin-sdk';
import { logger } from '@akoso/shared';
import { newEventBus } from './events';
import type { LoadedPlugin, PluginLoggerFactory, PluginSpec, Registry } from './types/registry';

const consoleLogger = (prefix: string): PluginLogger => ({
    info: (m) => logger.info({ prefix }, m),
    warn: (m) => logger.warn({ prefix }, m),
    error: (m) => logger.error({ prefix }, m),
});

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

    async function use(plugin: Plugin, options: Record<string, unknown> = {}, sourceName = plugin.name): Promise<void> {
        if (plugin.apiVersion > PLUGIN_API_VERSION) {
            throw new Error(
                `plugin ${plugin.name} needs plugin API v${plugin.apiVersion}; this Akoso has v${PLUGIN_API_VERSION}`
            );
        }
        if (plugins.some((p) => p.name === plugin.name)) throw new Error(`plugin ${plugin.name} is loaded twice`);
        await plugin.setup({
            options,
            log: log(plugin.name),
            on: (type, handler) => bus.on(type, handler),
            registerRunner: (a) => registerRunner(a),
            registerSource: (a) => registerSource(a),
        });
        loaded.push(plugin);
        plugins.push({ name: plugin.name, version: plugin.version, source: sourceName });
    }

    async function load(
        specs: PluginSpec[],
        baseDir: string = process.cwd()
    ): Promise<{ spec: PluginSpec; error: string }[]> {
        const failures: { spec: PluginSpec; error: string }[] = [];
        for (const spec of specs) {
            try {
                const target = /^[./~]|^[A-Za-z]:[\\/]/.test(spec.use) ? Bun.resolveSync(spec.use, baseDir) : spec.use;
                const mod = (await import(target)) as { default?: Plugin };
                if (!mod.default || typeof mod.default.setup !== 'function') {
                    throw new Error('module has no default export made with definePlugin()');
                }
                await use(mod.default, spec.options ?? {}, spec.use);
            } catch (error) {
                failures.push({ spec, error: error instanceof Error ? error.message : String(error) });
            }
        }
        return failures;
    }

    async function dispose(): Promise<void> {
        for (const plugin of loaded.reverse()) await plugin.dispose?.();
        loaded = [];
    }

    return { runners, sources, plugins, bus, registerRunner, registerSource, runner, source, use, load, dispose };
}
