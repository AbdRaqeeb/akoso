/** Load and save `.akoso/config.json`, with aroom's `.agent/config.json` as a fallback. */

import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expand, readJson, runSync, writeFileAtomic } from '@akoso/shared';
import { applyAgentFiles, updateAgentFileSpec } from './agents';
import { CONFIG_FILE, defaultProject, LEGACY_CONFIG_FILE } from './defaults';
import { type ConfigWriteOptions, recordConfigChange } from './history';
import { formatJson, jsonStyleFor } from './json-style';
import { deepMerge, isPlain, setPath } from './merge';
import { validatePlugins } from './plugins';
import { validatePolicy } from './policy';
import { configError } from './registry';
import { loadSettings } from './settings';
import type { ProjectConfig, ResolvedProject } from './types';

export const configPath = (repo: string): string => join(repo, CONFIG_FILE);
export const legacyConfigPath = (repo: string): string => join(repo, LEGACY_CONFIG_FILE);

export function currentBranch(repo: string): string {
    return runSync(['git', '-C', repo, 'branch', '--show-current']).stdout.trim();
}

/**
 * Turn an aroom `.agent/config.json` into this config's shape. Only the
 * differences need translating; everything else has the same keys.
 */
export function fromAroom(raw: Record<string, unknown>): Record<string, unknown> {
    const out = structuredClone(raw);
    // aroom's worktree folder must not be shared: both tools may run the same project
    // during the switch-over. Fall back to Akoso's own folder.
    delete out.worktree_root;
    // aroom ran the project's typecheck as the pre-merge gate when none was set.
    if (isPlain(out.commands) && !('pre_merge' in out.commands)) {
        const checks = Array.isArray(out.commands.checks) ? (out.commands.checks as unknown[]) : [];
        out.commands.pre_merge = checks.filter((c) => typeof c === 'string' && /typecheck|type-check|tsc/.test(c));
    }
    if (isPlain(out.tasks)) {
        const tasks = out.tasks as Record<string, unknown>;
        if ('adapter' in tasks) {
            tasks.source = tasks.adapter;
            delete tasks.adapter;
        }
    }
    return out;
}

/** The file's own contents (no defaults). `legacy` is true when read from aroom's file. */
export function readRawConfig(repo: string): { raw: Record<string, unknown>; legacy: boolean; exists: boolean } {
    if (existsSync(configPath(repo))) return { raw: readJson(configPath(repo), {}), legacy: false, exists: true };
    if (existsSync(legacyConfigPath(repo))) {
        return { raw: fromAroom(readJson(legacyConfigPath(repo), {})), legacy: true, exists: true };
    }
    return { raw: {}, legacy: false, exists: false };
}

/** Load a project's config with defaults and machine-specific values filled in. */
export function loadProject(path: string): ResolvedProject {
    const repo = expand(path);
    const { raw } = readRawConfig(repo);
    const cfg = deepMerge(defaultProject(), raw) as ProjectConfig;
    cfg.policy = validatePolicy(cfg.policy);
    cfg.plugins = validatePlugins(cfg.plugins ?? [], 'plugins');
    applyAgentFiles(cfg, repo);
    const settings = loadSettings();
    cfg.project = cfg.project || basename(repo);
    if (!raw.base_branch) cfg.base_branch = currentBranch(repo) || cfg.base_branch;
    if (!cfg.worktree_root) cfg.worktree_root = join(expand(settings.defaults.worktree_root), cfg.project);
    const rawLimits = isPlain(raw.limits) ? raw.limits : {};
    if (!('auto_merge' in rawLimits)) cfg.limits.auto_merge = settings.defaults.auto_merge;
    if (!('fix_rounds' in rawLimits)) cfg.limits.fix_rounds = settings.defaults.fix_rounds;
    if (process.env.AKOSO_MOCK) {
        for (const agent of Object.values(cfg.agents)) agent.runner = 'mock';
    }
    return { ...cfg, repo };
}

function previousFile(path: string): string | null {
    return existsSync(path) ? readFileSync(path, 'utf8') : null;
}

/** Write the config file. Defaults are kept in the file so it documents itself. */
export function saveProject(repo: string, cfg: ProjectConfig | ResolvedProject, options?: ConfigWriteOptions): void {
    const { repo: _ignored, ...clean } = cfg as ResolvedProject;
    writeRepoConfig(repo, clean, options);
}

/** Write one dotted key, keeping everything else in the file as it is. */
export function setConfigKey(
    repo: string,
    dotted: string,
    value: unknown,
    options?: ConfigWriteOptions
): ResolvedProject {
    const { raw } = readRawConfig(repo);
    setPath(raw, dotted, value);
    if (dotted === 'policy' || dotted.startsWith('policy.')) {
        raw.policy = validatePolicy(raw.policy);
    }
    if (dotted === 'plugins' || dotted.startsWith('plugins.')) {
        raw.plugins = validatePlugins(raw.plugins);
    }
    writeRepoConfig(repo, raw, options);
    const parts = dotted.split('.');
    if (parts.length === 3 && parts[0] === 'agents') {
        const role = parts[1] as string;
        const field = parts[2];
        if (field === 'runner' && typeof value === 'string')
            updateAgentFileSpec(repo, role, { runner: value }, options);
        else if (field === 'model' && typeof value === 'string')
            updateAgentFileSpec(repo, role, { model: value }, options);
        else if (field === 'timeout_min' && typeof value === 'number') {
            updateAgentFileSpec(repo, role, { timeout_min: value }, options);
        }
    }
    return loadProject(repo);
}

const MODEL_ID = /^[A-Za-z0-9._:/#@+-]*$/;

/** Change runner and/or model per agent role. `knownRunners` comes from the adapter registry. */
export function updateAgents(
    repo: string,
    updates: Record<string, { runner?: string; model?: string }>,
    knownRunners: string[],
    options?: ConfigWriteOptions
): ResolvedProject {
    const { raw } = readRawConfig(repo);
    const agents = (isPlain(raw.agents) ? raw.agents : {}) as Record<string, Record<string, unknown>>;
    for (const [role, values] of Object.entries(updates)) {
        if (values.runner !== undefined && !knownRunners.includes(values.runner)) {
            throw new Error(`unknown runner "${values.runner}" (available: ${knownRunners.join(', ')})`);
        }
        if (values.model !== undefined && !MODEL_ID.test(values.model))
            throw new Error(`invalid model id: ${values.model}`);
        const entry = isPlain(agents[role]) ? agents[role] : {};
        if (values.runner !== undefined) entry.runner = values.runner;
        if (values.model !== undefined) entry.model = values.model;
        agents[role] = entry;
    }
    raw.agents = agents;
    writeRepoConfig(repo, raw, options);
    for (const [role, values] of Object.entries(updates)) updateAgentFileSpec(repo, role, values, options);
    commitConfig(repo);
    return loadProject(repo);
}

/**
 * Commit the config file when it is the only tracked change, so a model
 * switch never leaves the base branch dirty (merges need it clean). Any other
 * work in progress is left alone.
 */
export function commitConfig(repo: string): boolean {
    const status = runSync(['git', '-C', repo, 'status', '--porcelain', '--untracked-files=no']).stdout.trim();
    const lines = status
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
    if (!lines.length) return false;
    const allowed = (line: string) => line === `M ${CONFIG_FILE}` || /^M \.akoso\/agents\/[^/]+\.md$/.test(line);
    if (!lines.includes(`M ${CONFIG_FILE}`) || !lines.every(allowed)) return false;
    runSync(['git', '-C', repo, 'add', '--', CONFIG_FILE, '.akoso/agents']);
    return runSync(['git', '-C', repo, 'commit', '-m', 'chore: update akoso config']).code === 0;
}

/** Write the repo's config file in the repo's own JSON style, so its formatter and lint accept it. */
function writeRepoConfig(repo: string, value: unknown, options?: ConfigWriteOptions): void {
    const path = configPath(repo);
    const previous = previousFile(path);
    writeFileAtomic(path, formatJson(value, jsonStyleFor(repo)));
    const snapshot = readFileSync(path, 'utf8');
    recordConfigChange(options, {
        repo,
        target: 'config',
        path: CONFIG_FILE,
        snapshot,
        previous,
    });
}

/** Replace `.akoso/config.json` with a stored validated snapshot (used by rollback). */
export function restoreProjectConfig(repo: string, snapshot: string, options?: ConfigWriteOptions): void {
    let parsed: unknown;
    try {
        parsed = JSON.parse(snapshot);
    } catch {
        throw configError('config snapshot is not valid JSON');
    }
    if (!isPlain(parsed)) throw configError('config snapshot must be a JSON object');
    if ('policy' in parsed) validatePolicy(parsed.policy);
    if ('plugins' in parsed) validatePlugins(parsed.plugins);
    const path = configPath(repo);
    const previous = previousFile(path);
    writeFileAtomic(path, snapshot);
    recordConfigChange(options, {
        repo,
        target: 'config',
        path: CONFIG_FILE,
        snapshot,
        previous,
    });
}
