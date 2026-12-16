/**
 * Named agent files: `.akoso/agents/<name>.md`.
 *
 * Each file has a small YAML-like frontmatter block (`role`, `runner`, `model`,
 * `skills[]`, optional `manager` and `timeout_min`, plus the optional heartbeat
 * settings `heartbeat` every N minutes and `wake_on: [assigned, commented, approved]`)
 * and a body of instructions that is added to every prompt for that agent. The
 * parser is intentionally tiny and strict so typos get a clear error instead of
 * being ignored.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomic } from '@akoso/shared';
import { defaultProject } from './defaults';
import { type ConfigWriteOptions, recordConfigChange } from './history';
import { configError } from './registry';
import type { AgentSpec, ProjectConfig } from './types';

export const AGENTS_DIR = '.akoso/agents';
export const DEFAULT_AGENT_NAMES = ['builder', 'verifier', 'researcher', 'lead'] as const;
export type DefaultAgentName = (typeof DEFAULT_AGENT_NAMES)[number];

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const AGENT_KEYS = new Set(['role', 'runner', 'model', 'skills', 'manager', 'timeout_min', 'heartbeat', 'wake_on']);
const DEFAULT_TIMEOUT_MIN = 45;
export const WAKE_TRIGGERS = ['assigned', 'commented', 'approved'] as const;
export type WakeTrigger = (typeof WAKE_TRIGGERS)[number];

export interface AgentFile {
    name: string;
    role: string;
    runner: string;
    model: string;
    skills: string[];
    manager: string | null;
    timeout_min: number;
    heartbeat_min: number;
    wake_triggers: WakeTrigger[];
    instructions: string;
    file: string;
}

export interface AgentFileInput {
    role: string;
    runner: string;
    model: string;
    skills: string[];
    manager: string | null;
    timeout_min: number;
    heartbeat_min?: number;
    wake_triggers?: WakeTrigger[];
    instructions: string;
}

const DEFAULT_BODIES: Record<DefaultAgentName, string> = {
    builder:
        "Follow the repository's `AGENTS.md` and existing conventions. Keep changes focused on the task, write tests for new behaviour, run the relevant checks, and commit in the project's style.",
    verifier:
        "Review the change against the task's acceptance criteria. Look for missing tests, edge cases, security problems and unrelated edits. Do not change implementation code.",
    researcher:
        'Answer the question with current, cited sources. Compare realistic options, state trade-offs and recommend one.',
    lead: 'Plan in the main checkout without changing anything. You are read-only: never edit files, commit, create worktrees or run destructive commands. Inspect the repository, docs, goals and existing issues, then reply with one JSON plan whose tasks have clear titles, acceptance criteria, suggested assignees and blockers.',
};

function unquote(value: string): string {
    const trimmed = value.trim();
    if (trimmed.length >= 2) {
        const first = trimmed[0];
        const last = trimmed[trimmed.length - 1];
        if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
            const inner = trimmed.slice(1, -1);
            return first === '"' ? inner.replace(/\\"/g, '"').replace(/\\\\/g, '\\') : inner.replace(/''/g, "'");
        }
    }
    return trimmed;
}

function parseInlineList(value: string, source: string, key: string): string[] {
    const text = value.trim();
    if (!text.startsWith('[') || !text.endsWith(']')) {
        throw configError(`${source}: ${key} must be a list like [a, b] or a block list`);
    }
    const inner = text.slice(1, -1).trim();
    if (!inner) return [];
    const items: string[] = [];
    let current = '';
    let quote: string | null = null;
    for (const ch of inner) {
        if (quote) {
            current += ch;
            if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") {
            quote = ch;
            current += ch;
        } else if (ch === ',') {
            const item = unquote(current).trim();
            if (!item) throw configError(`${source}: ${key} has an empty entry`);
            items.push(item);
            current = '';
        } else {
            current += ch;
        }
    }
    const last = unquote(current).trim();
    if (!last) throw configError(`${source}: ${key} has an empty entry`);
    items.push(last);
    return items;
}

function parseNullableString(value: string): string | null {
    const text = unquote(value).trim();
    if (!text || /^(null|~)$/i.test(text)) return null;
    return text;
}

function parseWakeTriggers(value: string | string[], source: string): WakeTrigger[] {
    const raw = Array.isArray(value) ? value : parseInlineList(value, source, 'wake_on');
    const out: WakeTrigger[] = [];
    for (const item of raw) {
        const trigger = item.trim().toLowerCase();
        if (!(WAKE_TRIGGERS as readonly string[]).includes(trigger)) {
            throw configError(`${source}: wake_on entries must be one of ${WAKE_TRIGGERS.join(', ')} (got "${item}")`);
        }
        if (!out.includes(trigger as WakeTrigger)) out.push(trigger as WakeTrigger);
    }
    return out;
}

/** Parse an agent markdown file's text. `source` is used in error messages. */
export function parseAgentText(text: string, name: string, source = `.akoso/agents/${name}.md`): AgentFile {
    if (!NAME.test(name)) {
        throw configError(`${source}: invalid agent name "${name}" (use letters, digits, . _ -)`);
    }
    const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const lines = normalized.split('\n');
    if (lines[0]?.trim() !== '---') {
        throw configError(`${source}: missing frontmatter (the file must start with ---)`);
    }
    let end = -1;
    for (let i = 1; i < lines.length; i++) {
        if (lines[i]?.trim() === '---') {
            end = i;
            break;
        }
    }
    if (end < 0) throw configError(`${source}: frontmatter is not closed with ---`);
    const frontmatter = lines.slice(1, end);
    const instructions = lines
        .slice(end + 1)
        .join('\n')
        .trim();

    const values = new Map<string, string | string[]>();
    for (let i = 0; i < frontmatter.length; i++) {
        const raw = frontmatter[i] ?? '';
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        if (line.startsWith('-')) {
            throw configError(`${source}: line ${i + 2}: unexpected list item without a key`);
        }
        const colon = line.indexOf(':');
        if (colon <= 0) throw configError(`${source}: line ${i + 2}: expected "key: value"`);
        const key = line.slice(0, colon).trim();
        if (!AGENT_KEYS.has(key)) {
            throw configError(
                `${source}: line ${i + 2}: unknown frontmatter key "${key}" (allowed: role, runner, model, skills, manager, timeout_min, heartbeat, wake_on)`
            );
        }
        if (values.has(key)) throw configError(`${source}: line ${i + 2}: duplicate key "${key}"`);
        const rest = line.slice(colon + 1).trim();
        if ((key === 'skills' || key === 'wake_on') && rest === '') {
            const items: string[] = [];
            let j = i + 1;
            for (; j < frontmatter.length; j++) {
                const itemLine = (frontmatter[j] ?? '').trim();
                if (!itemLine || itemLine.startsWith('#')) continue;
                if (!itemLine.startsWith('-')) break;
                const item = unquote(itemLine.slice(1)).trim();
                if (!item) throw configError(`${source}: line ${j + 2}: empty ${key} entry`);
                items.push(item);
            }
            values.set(key, items);
            i = j - 1;
            continue;
        }
        values.set(key, rest);
    }

    const role = String(values.get('role') ?? '').trim();
    if (!role) throw configError(`${source}: frontmatter needs a role`);
    const runner = String(values.get('runner') ?? '').trim();
    if (!runner) throw configError(`${source}: frontmatter needs a runner`);
    const modelRaw = values.get('model');
    const model = modelRaw === undefined ? '' : unquote(String(modelRaw));
    const skillsRaw = values.get('skills');
    let skills: string[] = [];
    if (Array.isArray(skillsRaw)) skills = skillsRaw;
    else if (typeof skillsRaw === 'string' && skillsRaw.trim()) {
        skills = parseInlineList(skillsRaw, source, 'skills');
    }
    const managerRaw = values.get('manager');
    const manager = managerRaw === undefined ? null : parseNullableString(String(managerRaw));
    let timeoutMin = DEFAULT_TIMEOUT_MIN;
    const timeoutRaw = values.get('timeout_min');
    if (timeoutRaw !== undefined) {
        const parsed = Number(unquote(String(timeoutRaw)));
        if (!Number.isFinite(parsed) || parsed <= 0) {
            throw configError(`${source}: timeout_min must be a positive number of minutes`);
        }
        timeoutMin = parsed;
    }
    let heartbeatMin = 0;
    const heartbeatRaw = values.get('heartbeat');
    if (heartbeatRaw !== undefined) {
        const text = unquote(String(heartbeatRaw)).trim().toLowerCase();
        if (text === 'off' || text === 'false') heartbeatMin = 0;
        else {
            const parsed = Number(text);
            if (!Number.isInteger(parsed) || parsed < 0) {
                throw configError(`${source}: heartbeat must be 0 (off) or a positive whole number of minutes`);
            }
            heartbeatMin = parsed;
        }
    }
    const wakeRaw = values.get('wake_on');
    const wakeTriggers = wakeRaw === undefined ? [] : parseWakeTriggers(wakeRaw, source);
    return {
        name,
        role,
        runner,
        model,
        skills,
        manager,
        timeout_min: timeoutMin,
        heartbeat_min: heartbeatMin,
        wake_triggers: wakeTriggers,
        instructions,
        file: source,
    };
}

/** Read one agent file. */
export function readAgentFile(repo: string, name: string): AgentFile {
    const rel = `${AGENTS_DIR}/${name}.md`;
    const path = join(repo, AGENTS_DIR, `${name}.md`);
    if (!existsSync(path)) throw configError(`no agent file ${rel}`);
    try {
        return parseAgentText(readFileSync(path, 'utf8'), name, rel);
    } catch (error) {
        if (error instanceof Error && error.message.startsWith(rel)) throw error;
        const message = error instanceof Error ? error.message : String(error);
        throw configError(`${rel}: ${message}`);
    }
}

/** Read every `.akoso/agents/*.md` file in a repo, sorted by file name. Missing folder means no files. */
export function readAgentFiles(repo: string): AgentFile[] {
    const dir = join(repo, AGENTS_DIR);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return [];
    const files = readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith('.md') && !entry.name.startsWith('.'))
        .map((entry) => entry.name.slice(0, -3))
        .sort();
    return files.map((name) => readAgentFile(repo, name));
}

/** The file agent that stands for a role when none is named explicitly. */
export function preferredAgentForRole(files: AgentFile[], role: string): AgentFile | undefined {
    const matches = files.filter((file) => file.role === role);
    return matches.find((file) => file.name === role) ?? matches[0];
}

/** Apply file agents on top of the legacy `agents` config: files win per role. */
export function applyAgentFiles(config: ProjectConfig, repo: string): void {
    const files = readAgentFiles(repo);
    const roles = new Set(files.map((file) => file.role));
    for (const role of roles) {
        const chosen = preferredAgentForRole(files, role);
        if (!chosen) continue;
        config.agents[role] = {
            runner: chosen.runner,
            model: chosen.model,
            timeout_min: chosen.timeout_min,
        };
    }
}

function yamlString(value: string): string {
    if (value === '') return '""';
    if (/^[A-Za-z0-9._:/#@+-]+$/.test(value)) return value;
    return JSON.stringify(value);
}

/** Render an agent file in the canonical format. */
export function formatAgentFile(agent: AgentFileInput): string {
    const lines = [
        '---',
        `role: ${yamlString(agent.role)}`,
        `runner: ${yamlString(agent.runner)}`,
        `model: ${yamlString(agent.model)}`,
        `skills: [${agent.skills.map(yamlString).join(', ')}]`,
    ];
    if (agent.manager) lines.push(`manager: ${yamlString(agent.manager)}`);
    lines.push(`timeout_min: ${agent.timeout_min}`);
    if (agent.heartbeat_min && agent.heartbeat_min > 0) lines.push(`heartbeat: ${agent.heartbeat_min}`);
    if (agent.wake_triggers?.length) lines.push(`wake_on: [${agent.wake_triggers.map(yamlString).join(', ')}]`);
    lines.push('---', '');
    const body = agent.instructions.trim();
    lines.push(body ? `${body}\n` : '');
    return lines.join('\n');
}

export function defaultAgentBody(name: DefaultAgentName): string {
    return DEFAULT_BODIES[name];
}

/** Build one default team file's contents. */
export function defaultAgentFile(name: DefaultAgentName, spec?: AgentSpec): string {
    const fallback = defaultProject().agents[name] ?? { runner: 'claude', model: '', timeout_min: DEFAULT_TIMEOUT_MIN };
    const chosen = spec ?? fallback;
    return formatAgentFile({
        role: name,
        runner: chosen.runner,
        model: chosen.model,
        skills: [],
        manager: null,
        timeout_min: chosen.timeout_min,
        instructions: defaultAgentBody(name),
    });
}

/**
 * Write the default team files (builder, verifier, researcher, lead) for missing
 * files only, using the project's current config values so files and config
 * agree on the first write. Existing files are never overwritten.
 */
export function writeDefaultAgentFiles(
    repo: string,
    specs: Record<string, AgentSpec> = defaultProject().agents,
    options?: ConfigWriteOptions
): string[] {
    const dir = join(repo, AGENTS_DIR);
    mkdirSync(dir, { recursive: true });
    const created: string[] = [];
    for (const name of DEFAULT_AGENT_NAMES) {
        const path = join(dir, `${name}.md`);
        if (existsSync(path)) continue;
        const snapshot = defaultAgentFile(name, specs[name]);
        const rel = `${AGENTS_DIR}/${name}.md`;
        writeFileSync(path, snapshot);
        recordConfigChange(options, {
            repo,
            target: 'agent',
            path: rel,
            snapshot,
            previous: null,
        });
        created.push(rel);
    }
    return created;
}

/** Update an existing agent file's runner/model/timeout, preserving its body and other fields. */
export function updateAgentFileSpec(
    repo: string,
    role: string,
    changes: Partial<Pick<AgentSpec, 'runner' | 'model' | 'timeout_min'>>,
    options?: ConfigWriteOptions
): string | null {
    const files = readAgentFiles(repo);
    const chosen = preferredAgentForRole(files, role);
    if (!chosen) return null;
    const updated: AgentFileInput = {
        role: chosen.role,
        runner: changes.runner ?? chosen.runner,
        model: changes.model ?? chosen.model,
        skills: chosen.skills,
        manager: chosen.manager,
        timeout_min: changes.timeout_min ?? chosen.timeout_min,
        heartbeat_min: chosen.heartbeat_min,
        wake_triggers: chosen.wake_triggers,
        instructions: chosen.instructions,
    };
    const path = join(repo, AGENTS_DIR, `${chosen.name}.md`);
    const previous = existsSync(path) ? readFileSync(path, 'utf8') : null;
    const snapshot = formatAgentFile(updated);
    writeFileAtomic(path, snapshot);
    recordConfigChange(options, {
        repo,
        target: 'agent',
        path: `${AGENTS_DIR}/${chosen.name}.md`,
        snapshot,
        previous,
    });
    return chosen.name;
}

/**
 * Write one agent markdown file (new or replacement) after validating its
 * frontmatter and path, recording the change through `options.history`.
 */
export function writeAgentFileContent(
    repo: string,
    relPath: string,
    text: string,
    options?: ConfigWriteOptions
): string {
    const prefix = `${AGENTS_DIR}/`;
    const rest = relPath.startsWith(prefix) ? relPath.slice(prefix.length) : '';
    if (!rest || rest.includes('/') || rest.includes('\\') || !rest.endsWith('.md')) {
        throw configError(`invalid agent file path "${relPath}" (expected ${AGENTS_DIR}/<name>.md)`);
    }
    const name = rest.slice(0, -3);
    parseAgentText(text, name, relPath);
    const path = join(repo, AGENTS_DIR, `${name}.md`);
    const previous = existsSync(path) ? readFileSync(path, 'utf8') : null;
    writeFileAtomic(path, text);
    recordConfigChange(options, {
        repo,
        target: 'agent',
        path: `${AGENTS_DIR}/${name}.md`,
        snapshot: text,
        previous,
    });
    return name;
}

/** Replace an agent file with a stored snapshot (used by rollback). */
export function restoreAgentFile(
    repo: string,
    relPath: string,
    snapshot: string,
    options?: ConfigWriteOptions
): string {
    return writeAgentFileContent(repo, relPath, snapshot, options);
}
