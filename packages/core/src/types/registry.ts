import type { RunnerAdapter, TaskSourceAdapter } from '@akoso/adapter-sdk';
import type { Plugin, PluginLogger, PluginPanel } from '@akoso/plugin-sdk';
import type { EventBus } from './events';

export interface PluginSpec {
    /** Package name or file path. */
    use: string;
    options?: Record<string, unknown>;
}

export interface LoadedPlugin {
    id: string;
    name: string;
    version: string;
    apiVersion: number;
    source: string;
    panels: PluginPanel[];
}

export interface LoadedPluginPanel extends PluginPanel {
    pluginId: string;
    pluginName: string;
}

export interface LoadedPluginRoute {
    id: string;
    routes: NonNullable<Plugin['routes']>;
}

export interface Registry {
    readonly runners: Map<string, RunnerAdapter>;
    readonly sources: Map<string, TaskSourceAdapter>;
    readonly plugins: LoadedPlugin[];
    readonly bus: EventBus;
    registerRunner(adapter: RunnerAdapter): void;
    registerSource(adapter: TaskSourceAdapter): void;
    runner(id: string): RunnerAdapter;
    source(id: string): TaskSourceAdapter;
    use(plugin: Plugin, options?: Record<string, unknown>, source?: string): Promise<void>;
    load(specs: PluginSpec[], baseDir?: string): Promise<{ spec: PluginSpec; error: string }[]>;
    /** All registered panels, flattened with their owning plugin metadata. */
    panels(): LoadedPluginPanel[];
    /** Registered plugin route hooks for the server to mount under `/api/plugins/<id>/`. */
    pluginRoutes(): LoadedPluginRoute[];
    dispose(): Promise<void>;
}

export type PluginLoggerFactory = (name: string) => PluginLogger;
