/**
 * Read-only view of Agent Room (aroom) state for `akoso import aroom`.
 * Nothing here writes to aroom's registry, config, task files or run folders.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { expand, readJson } from '@akoso/shared';

export interface AroomRegistryProject {
    name: string;
    path: string;
}

export interface AroomTaskConfig {
    adapter: string;
    options: Record<string, unknown>;
}

export interface AroomBlockedEntry {
    key: string;
    reason: string;
    at: string | null;
}

export interface AroomRun {
    folder: string;
    run: Record<string, unknown>;
}

export interface AroomProjectData {
    configured: boolean;
    tasks: AroomTaskConfig | null;
    blocked: AroomBlockedEntry[];
    runs: AroomRun[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** aroom's registry path from util.py: `$XDG_CONFIG_HOME/agent-room/registry.json`. */
export function defaultAroomRegistryPath(): string {
    const base = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
    return join(base, 'agent-room', 'registry.json');
}

/** Resolve `--from`: a registry file, or the config directory holding registry.json. */
export function resolveAroomRegistryPath(from?: string): string {
    if (!from) return defaultAroomRegistryPath();
    const path = expand(from);
    if (existsSync(path) && statSync(path).isDirectory()) return join(path, 'registry.json');
    if (!existsSync(path) && !path.toLowerCase().endsWith('.json')) return join(path, 'registry.json');
    return path;
}

export function readAroomRegistry(path: string): AroomRegistryProject[] {
    if (!existsSync(path)) {
        throw new Error(`no aroom registry at ${path}. Pass --from <registry.json or config directory>.`);
    }
    const raw = readJson<unknown>(path, null);
    if (!isRecord(raw)) throw new Error(`could not read aroom registry: ${path}`);
    const projects = raw.projects;
    if (projects === undefined || projects === null) return [];
    if (!isRecord(projects)) throw new Error(`invalid aroom registry: projects must be an object (${path})`);
    const entries: AroomRegistryProject[] = [];
    for (const [name, value] of Object.entries(projects)) {
        if (typeof value !== 'string' || !value.trim()) continue;
        entries.push({ name, path: expand(value) });
    }
    return entries;
}

function taskConfig(repo: string): AroomTaskConfig | null {
    const path = join(repo, '.agent', 'config.json');
    if (!existsSync(path)) return null;
    const raw = readJson<unknown>(path, {});
    const config = isRecord(raw) ? raw : {};
    const tasks = isRecord(config.tasks) ? config.tasks : {};
    const adapter =
        (typeof tasks.adapter === 'string' && tasks.adapter) ||
        (typeof tasks.source === 'string' && tasks.source) ||
        'markdown';
    const options: Record<string, unknown> = { ...tasks };
    delete options.adapter;
    delete options.source;
    if (adapter === 'markdown') {
        if (typeof options.file !== 'string' || !options.file) options.file = 'docs/PLAN.md';
        if (typeof options.id_regex !== 'string' || !options.id_regex) {
            options.id_regex = '[A-Z]+-?\\d+(?:\\.\\d+)*';
        }
    } else if (adapter === 'files') {
        if (typeof options.file !== 'string' || !options.file) options.file = '.agent/tasks';
    }
    return { adapter, options };
}

function blockedEntries(repo: string): AroomBlockedEntry[] {
    const path = join(repo, '.agent', 'blocked.json');
    if (!existsSync(path)) return [];
    const raw = readJson<unknown>(path, {});
    if (!isRecord(raw)) return [];
    const entries: AroomBlockedEntry[] = [];
    for (const [key, value] of Object.entries(raw)) {
        if (isRecord(value)) {
            const reason = typeof value.reason === 'string' ? value.reason : String(value.reason ?? '');
            const at = typeof value.at === 'string' && value.at ? value.at : null;
            entries.push({ key, reason, at });
        } else if (typeof value === 'string') {
            entries.push({ key, reason: value, at: null });
        }
    }
    return entries;
}

function runs(repo: string): AroomRun[] {
    const root = join(repo, '.agent', 'runs');
    if (!existsSync(root)) return [];
    let folders: string[];
    try {
        folders = readdirSync(root, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name)
            .sort();
    } catch {
        return [];
    }
    const found: AroomRun[] = [];
    for (const folder of folders) {
        const file = join(root, folder, 'run.json');
        if (!existsSync(file)) continue;
        try {
            const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
            if (isRecord(parsed)) found.push({ folder, run: parsed });
        } catch {
            // A torn or unreadable run.json is ignored; aroom's dashboard does the same.
        }
    }
    return found;
}

export function readAroomProject(repo: string): AroomProjectData {
    const tasks = taskConfig(repo);
    return {
        configured: tasks !== null,
        tasks,
        blocked: blockedEntries(repo),
        runs: runs(repo),
    };
}

/** Stable identity of one last-run snapshot: task folder plus its start time. */
export function aroomRunKey(entry: AroomRun): string {
    const started = typeof entry.run.started === 'string' ? entry.run.started : '';
    return `${entry.folder}:${started}`;
}
