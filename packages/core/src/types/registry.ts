import type { RunnerAdapter, TaskSourceAdapter } from '@akoso/adapter-sdk';
import type { Plugin, PluginLogger } from '@akoso/plugin-sdk';
import type { EventBus } from './events';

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
    dispose(): Promise<void>;
}

export type PluginLoggerFactory = (name: string) => PluginLogger;
