/**
 * Named agent files: `.akoso/agents/<name>.md`.
 *
 * Each file has a small YAML-like frontmatter block (`role`, `runner`, `model`,
 * `skills[]`, optional `manager` and `timeout_min`, plus the optional heartbeat
 * settings `heartbeat` every N minutes and `wake_on: [assigned, commented, approved]`,
 * plus optional per-agent MCP servers `mcp: { <name>: { command, args, env } }`)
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
const MCP_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const AGENT_KEYS = new Set([
    'role',
    'runner',
    'model',
    'skills',
    'manager',
    'timeout_min',
    'heartbeat',
    'wake_on',
    'mcp',
]);

/** One MCP server launched by the runner for a named agent. */
export interface McpServerConfig {
    command: string;
    args?: string[];
    env?: Record<string, string>;
}

export type McpConfig = Record<string, McpServerConfig>;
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
    mcp: McpConfig;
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
    mcp?: McpConfig;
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
        if (first === '"' && last === '"') {
            try {
                const parsed = JSON.parse(trimmed) as unknown;
                if (typeof parsed === 'string') return parsed;
            } catch {
                /* fall back to simple unescaping */
            }
            return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
        }
        if (first === "'" && last === "'") return trimmed.slice(1, -1).replace(/''/g, "'");
    }
    return trimmed;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Validate and canonicalize an MCP server mapping (frontmatter, templates and
 * database rows). Throws a plain Error; callers wrap it in their own error type.
 */
export function validateMcpConfig(value: unknown, where = 'mcp'): McpConfig {
    if (!isPlainObject(value)) {
        throw new Error(`${where} must be a mapping of server names to { command, args, env }`);
    }
    const out: McpConfig = {};
    for (const [name, rawSpec] of Object.entries(value)) {
        if (!MCP_NAME.test(name)) {
            throw new Error(`${where}: invalid MCP server name "${name}" (use letters, digits, . _ -)`);
        }
        if (name.toLowerCase() === 'akoso') {
            throw new Error(`${where}: MCP server name "${name}" is reserved; Akoso's own server is always included`);
        }
        if (!isPlainObject(rawSpec)) {
            throw new Error(`${where}.${name} must be an object with command, optional args and env`);
        }
        for (const key of Object.keys(rawSpec)) {
            if (key !== 'command' && key !== 'args' && key !== 'env') {
                throw new Error(`${where}.${name}: unknown field "${key}" (allowed: command, args, env)`);
            }
        }
        const { command, args, env } = rawSpec;
        if (typeof command !== 'string' || !command.trim()) {
            throw new Error(`${where}.${name} needs a non-empty command`);
        }
        const spec: McpServerConfig = { command };
        if (args !== undefined) {
            if (!Array.isArray(args) || args.some((item) => typeof item !== 'string')) {
                throw new Error(`${where}.${name}.args must be a list of strings`);
            }
            spec.args = [...(args as string[])];
        }
        if (env !== undefined) {
            if (!isPlainObject(env)) {
                throw new Error(`${where}.${name}.env must be a mapping of names to strings`);
            }
            const values: Record<string, string> = {};
            for (const [key, item] of Object.entries(env)) {
                if (typeof item !== 'string') {
                    throw new Error(`${where}.${name}.env.${key} must be a string`);
                }
                values[key] = item;
            }
            spec.env = values;
        }
        out[name] = spec;
    }
    return out;
}

interface McpBlockLine {
    indent: number;
    text: string;
    lineNo: number;
}

function lineIndent(raw: string, source: string, lineNo: number): number {
    let indent = 0;
    for (const ch of raw) {
        if (ch === ' ') indent++;
        else if (ch === '\t') throw configError(`${source}: line ${lineNo}: tabs are not allowed for indentation`);
        else break;
    }
    return indent;
}

function parseMcpScalar(text: string, source: string, lineNo: number): unknown {
    const trimmed = text.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
            return JSON.parse(trimmed) as unknown;
        } catch {
            if (trimmed.startsWith('[')) {
                try {
                    return parseInlineList(trimmed, source, 'mcp');
                } catch {
                    /* report with the line number below */
                }
            }
            throw configError(`${source}: line ${lineNo}: invalid inline JSON value`);
        }
    }
    return unquote(trimmed);
}

function parseMcpList(
    lines: McpBlockLine[],
    start: number,
    indent: number,
    source: string
): { value: unknown[]; next: number } {
    const out: unknown[] = [];
    let i = start;
    while (i < lines.length) {
        const line = lines[i] as McpBlockLine;
        if (line.indent < indent) break;
        if (line.indent > indent) {
            throw configError(`${source}: line ${line.lineNo}: unexpected indentation`);
        }
        if (!line.text.startsWith('-')) break;
        const item = line.text.slice(1).trim();
        if (!item) throw configError(`${source}: line ${line.lineNo}: empty list entry`);
        out.push(parseMcpScalar(item, source, line.lineNo));
        i++;
    }
    return { value: out, next: i };
}

function parseMcpMap(
    lines: McpBlockLine[],
    start: number,
    indent: number,
    source: string
): { value: Record<string, unknown>; next: number } {
    const out: Record<string, unknown> = {};
    let i = start;
    while (i < lines.length) {
        const line = lines[i] as McpBlockLine;
        if (line.indent < indent) break;
        if (line.indent > indent) {
            throw configError(`${source}: line ${line.lineNo}: unexpected indentation`);
        }
        if (line.text.startsWith('-')) {
            throw configError(`${source}: line ${line.lineNo}: unexpected list item without a key`);
        }
        const colon = line.text.indexOf(':');
        if (colon <= 0) throw configError(`${source}: line ${line.lineNo}: expected "key: value"`);
        const key = unquote(line.text.slice(0, colon));
        if (!key) throw configError(`${source}: line ${line.lineNo}: empty key`);
        if (Object.hasOwn(out, key)) throw configError(`${source}: line ${line.lineNo}: duplicate key "${key}"`);
        const rest = line.text.slice(colon + 1).trim();
        i++;
        if (rest === '') {
            if (i < lines.length && (lines[i] as McpBlockLine).indent > indent) {
                const childIndent = (lines[i] as McpBlockLine).indent;
                if ((lines[i] as McpBlockLine).text.startsWith('-')) {
                    const list = parseMcpList(lines, i, childIndent, source);
                    out[key] = list.value;
                    i = list.next;
                } else {
                    const map = parseMcpMap(lines, i, childIndent, source);
                    out[key] = map.value;
                    i = map.next;
                }
            } else {
                out[key] = null;
            }
        } else {
            out[key] = parseMcpScalar(rest, source, line.lineNo);
        }
    }
    return { value: out, next: i };
}

function parseMcpBlock(lines: McpBlockLine[], source: string): McpConfig {
    const parsed = parseMcpMap(lines, 0, (lines[0] as McpBlockLine).indent, source);
    try {
        return validateMcpConfig(parsed.value, 'mcp');
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw configError(`${source}: ${message}`);
    }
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
    const seenKeys = new Set<string>();
    let mcp: McpConfig = {};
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
                `${source}: line ${i + 2}: unknown frontmatter key "${key}" (allowed: role, runner, model, skills, manager, timeout_min, heartbeat, wake_on, mcp)`
            );
        }
        if (seenKeys.has(key)) throw configError(`${source}: line ${i + 2}: duplicate key "${key}"`);
        seenKeys.add(key);
        const rest = line.slice(colon + 1).trim();
        if (key === 'mcp') {
            if (rest) {
                if (!rest.startsWith('{')) {
                    throw configError(
                        `${source}: line ${i + 2}: mcp must be a block mapping or an inline JSON object like {}`
                    );
                }
                let parsed: unknown;
                try {
                    parsed = JSON.parse(rest) as unknown;
                } catch {
                    throw configError(`${source}: line ${i + 2}: mcp is not valid inline JSON`);
                }
                try {
                    mcp = validateMcpConfig(parsed, 'mcp');
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    throw configError(`${source}: ${message}`);
                }
                continue;
            }
            const baseIndent = lineIndent(raw, source, i + 2);
            const block: McpBlockLine[] = [];
            let j = i + 1;
            for (; j < frontmatter.length; j++) {
                const blockRaw = frontmatter[j] ?? '';
                const blockText = blockRaw.trim();
                if (!blockText || blockText.startsWith('#')) continue;
                const indent = lineIndent(blockRaw, source, j + 2);
                if (indent <= baseIndent) break;
                block.push({ indent, text: blockText, lineNo: j + 2 });
            }
            if (!block.length) throw configError(`${source}: line ${i + 2}: mcp needs a server mapping or {}`);
            mcp = parseMcpBlock(block, source);
            i = j - 1;
            continue;
        }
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
        mcp,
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

function formatMcpBlock(mcp: McpConfig): string[] {
    const lines = ['mcp:'];
    for (const [name, server] of Object.entries(mcp)) {
        lines.push(`  ${yamlString(name)}:`);
        lines.push(`    command: ${yamlString(server.command)}`);
        if (server.args !== undefined) {
            lines.push(`    args: [${server.args.map(yamlString).join(', ')}]`);
        }
        if (server.env !== undefined) {
            const entries = Object.entries(server.env);
            if (!entries.length) {
                lines.push('    env: {}');
            } else {
                lines.push('    env:');
                for (const [key, value] of entries) lines.push(`      ${yamlString(key)}: ${yamlString(value)}`);
            }
        }
    }
    return lines;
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
    if (agent.mcp && Object.keys(agent.mcp).length > 0) lines.push(...formatMcpBlock(agent.mcp));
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
        mcp: chosen.mcp,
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
