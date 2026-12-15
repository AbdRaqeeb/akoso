import type { RunnerAdapter, TaskSourceAdapter } from '@alakoso/adapter-sdk';
import { PLUGIN_API_VERSION, type Plugin, type PluginLogger } from '@alakoso/plugin-sdk';
import { logger } from '@alakoso/shared';
import { EventBus } from './events';

export interface PluginSpec {
    /** Package name or file path. */
    use: string;
    options?: Record<string, unknown>;
}

export interface LoadedPlugin {
    name: string;
    version: string;
    source: string;
}

const consoleLogger = (prefix: string): PluginLogger => ({
    info: (m) => logger.info({ prefix }, m),
    warn: (m) => logger.warn({ prefix }, m),
    error: (m) => logger.error({ prefix }, m),
});

/**
 * Everything that can be plugged in: runners, task sources, plugins, and the
 * event bus they share. Built-in adapters are registered the same way as
 * third-party ones, so core never special-cases Claude or OpenCode.
 */
export class Registry {
    readonly runners = new Map<string, RunnerAdapter>();
    readonly sources = new Map<string, TaskSourceAdapter>();
    readonly plugins: LoadedPlugin[] = [];
    private loaded: Plugin[] = [];
    readonly bus: EventBus;

    constructor(private logger: (name: string) => PluginLogger = consoleLogger) {
        this.bus = new EventBus((error, event) =>
            this.logger('events').error(`handler for ${event.type} failed: ${String(error)}`)
        );
    }

    registerRunner(adapter: RunnerAdapter): void {
        if (this.runners.has(adapter.id)) throw new Error(`runner "${adapter.id}" is already registered`);
        this.runners.set(adapter.id, adapter);
    }

    registerSource(adapter: TaskSourceAdapter): void {
        if (this.sources.has(adapter.id)) throw new Error(`task source "${adapter.id}" is already registered`);
        this.sources.set(adapter.id, adapter);
    }

    runner(id: string): RunnerAdapter {
        const adapter = this.runners.get(id);
        if (!adapter) {
            const known = [...this.runners.keys()].join(', ') || 'none';
            throw new Error(`unknown runner "${id}" (registered: ${known})`);
        }
        return adapter;
    }

    source(id: string): TaskSourceAdapter {
        const adapter = this.sources.get(id);
        if (!adapter) {
            const known = [...this.sources.keys()].join(', ') || 'none';
            throw new Error(`unknown task source "${id}" (registered: ${known})`);
        }
        return adapter;
    }

    /** Set up an already-imported plugin. */
    async use(plugin: Plugin, options: Record<string, unknown> = {}, source = plugin.name): Promise<void> {
        if (plugin.apiVersion > PLUGIN_API_VERSION) {
            throw new Error(
                `plugin ${plugin.name} needs plugin API v${plugin.apiVersion}; this Alákòóso has v${PLUGIN_API_VERSION}`
            );
        }
        if (this.plugins.some((p) => p.name === plugin.name)) throw new Error(`plugin ${plugin.name} is loaded twice`);
        await plugin.setup({
            options,
            log: this.logger(plugin.name),
            on: (type, handler) => this.bus.on(type, handler),
            registerRunner: (a) => this.registerRunner(a),
            registerSource: (a) => this.registerSource(a),
        });
        this.loaded.push(plugin);
        this.plugins.push({ name: plugin.name, version: plugin.version, source });
    }

    /** Import plugins listed in config. A plugin that fails to load is reported, not fatal. */
    async load(specs: PluginSpec[], baseDir: string = process.cwd()): Promise<{ spec: PluginSpec; error: string }[]> {
        const failures: { spec: PluginSpec; error: string }[] = [];
        for (const spec of specs) {
            try {
                const target = /^[./~]|^[A-Za-z]:[\\/]/.test(spec.use) ? Bun.resolveSync(spec.use, baseDir) : spec.use;
                const mod = (await import(target)) as { default?: Plugin };
                if (!mod.default || typeof mod.default.setup !== 'function') {
                    throw new Error('module has no default export made with definePlugin()');
                }
                await this.use(mod.default, spec.options ?? {}, spec.use);
            } catch (error) {
                failures.push({ spec, error: error instanceof Error ? error.message : String(error) });
            }
        }
        return failures;
    }

    async dispose(): Promise<void> {
        for (const plugin of this.loaded.reverse()) await plugin.dispose?.();
        this.loaded = [];
    }
}
