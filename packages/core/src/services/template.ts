/**
 * Project templates (T35): export a project's team (agents, repo and
 * agent-referenced shared skills, routines, policy and budgets) as versioned
 * JSON, import one into a project, and manage the global template library at
 * `<config>/templates/*.json`. Secrets are never read into or written from a
 * template: the secrets table, routine webhook secrets and server settings are
 * not part of the shape, and imported routines get fresh webhook secrets.
 */

import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
    type AgentFile,
    formatAgentFile,
    loadProject,
    type McpConfig,
    parseAgentText,
    readAgentFiles,
    setConfigKey,
    validateMcpConfig,
    validatePolicy,
    WAKE_TRIGGERS,
    writeAgentFileContent,
} from '@akoso/config';
import { appError, isAppError, logger, nowIso, templatesDir, writeFileAtomic, writeJsonAtomic } from '@akoso/shared';
import { newActivityRepository } from '../repositories/activity';
import { newAgentRepository } from '../repositories/agent';
import { newBudgetRepository } from '../repositories/budget';
import { newIssueRepository } from '../repositories/issue';
import { newRoutineRepository } from '../repositories/routine';
import type { WakeTrigger } from '../types/agent';
import { normalizeRoutineTemplate, validateRoutineCron } from '../types/routine';
import type {
    ExportTemplateInput,
    ImportTemplateInput,
    ProjectTemplate,
    TemplateAgent,
    TemplateBudget,
    TemplateImportResult,
    TemplateLibrarySummary,
    TemplateRoutine,
    TemplateSkill,
} from '../types/template';
import { TEMPLATE_VERSION } from '../types/template';
import { newAgentService } from './agent';
import { newBudgetServiceFromDb } from './budget';
import { newRoutineService } from './routine';
import { assertSkillName, newSkillsService, parseSkillText } from './skills';

export const TEMPLATE_FILE_EXT = '.json';
export const MAX_TEMPLATE_FILE_BYTES = 512 * 1024;
export const MAX_TEMPLATE_SKILL_BYTES = 2 * 1024 * 1024;
export const MAX_TEMPLATE_SKILL_FILES = 200;

const AGENT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const LIBRARY_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

function invalid(message: string) {
    return appError('template/invalid', message);
}

function requireString(value: unknown, where: string): string {
    if (typeof value !== 'string') throw invalid(`${where} must be a string`);
    return value;
}

function requireNonEmpty(value: unknown, where: string): string {
    if (typeof value !== 'string' || !value.trim()) throw invalid(`${where} must be a non-empty string`);
    return value.trim();
}

function requireStringList(value: unknown, where: string): string[] {
    if (value === undefined) return [];
    if (!Array.isArray(value)) throw invalid(`${where} must be a list of strings`);
    const out: string[] = [];
    for (const item of value) {
        if (typeof item !== 'string' || !item.trim()) {
            throw invalid(`${where} entries must be non-empty strings`);
        }
        const trimmed = item.trim();
        if (!out.includes(trimmed)) out.push(trimmed);
    }
    return out;
}

function parseAgentName(value: unknown, where: string): string {
    const name = requireNonEmpty(value, where);
    if (!AGENT_NAME.test(name)) {
        throw invalid(`${where}: invalid agent name "${name}" (use letters, digits, . _ -)`);
    }
    return name;
}

function parseSkillNameValue(value: unknown, where: string): string {
    try {
        return assertSkillName(requireString(value, where));
    } catch (error) {
        if (error instanceof Error) throw invalid(`${where}: ${error.message}`);
        throw invalid(`${where}: invalid skill name`);
    }
}

/** Validate a template file's relative POSIX path and reject traversal, absolute paths and Windows-unsafe names. */
export function safeTemplatePath(raw: unknown, where: string): string {
    if (typeof raw !== 'string' || !raw) throw invalid(`${where} must be a non-empty relative path`);
    if (raw.trim() !== raw) throw invalid(`${where} must not have leading or trailing spaces`);
    if (raw.includes('\\')) throw invalid(`${where} must use / separators (got "${raw}")`);
    if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) {
        throw invalid(`${where} must be a relative path inside the skill folder (got "${raw}")`);
    }
    const parts = raw.split('/');
    if (parts.length > 32) throw invalid(`${where} is nested too deeply`);
    for (const part of parts) {
        if (!part || part === '.' || part === '..') {
            throw invalid(`${where} must not contain empty, "." or ".." segments (got "${raw}")`);
        }
        // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
        if (/[\0-\x1f\x7f<>:"|?*]/.test(part) || part.endsWith('.') || part.endsWith(' ')) {
            throw invalid(`${where} has characters that are not safe in file names (got "${raw}")`);
        }
        if (WINDOWS_RESERVED.test(part)) {
            throw invalid(`${where} uses a reserved file name "${part}"`);
        }
    }
    return parts.join('/');
}

function parseWakeTriggersValue(value: unknown, where: string): WakeTrigger[] {
    if (value === undefined) return [];
    if (!Array.isArray(value)) throw invalid(`${where} must be a list of ${WAKE_TRIGGERS.join(', ')}`);
    const out: WakeTrigger[] = [];
    for (const item of value) {
        if (typeof item !== 'string') throw invalid(`${where} entries must be strings`);
        const trigger = item.trim().toLowerCase();
        if (!(WAKE_TRIGGERS as readonly string[]).includes(trigger)) {
            throw invalid(`${where} entries must be one of ${WAKE_TRIGGERS.join(', ')} (got "${item}")`);
        }
        if (!out.includes(trigger as WakeTrigger)) out.push(trigger as WakeTrigger);
    }
    return out;
}

function parseTemplateAgent(value: unknown, index: number): TemplateAgent {
    const where = `agents[${index}]`;
    if (!isRecord(value)) throw invalid(`${where} must be an object`);
    const name = parseAgentName(value.name, `${where}.name`);
    const role = requireNonEmpty(value.role, `${where}.role`);
    const runner = requireNonEmpty(value.runner, `${where}.runner`);
    const model = value.model === undefined ? '' : requireString(value.model, `${where}.model`).trim();
    const skills = requireStringList(value.skills, `${where}.skills`).map((skill) =>
        parseSkillNameValue(skill, `${where}.skills`)
    );
    let manager: string | null = null;
    if (value.manager !== undefined && value.manager !== null) {
        if (typeof value.manager !== 'string') throw invalid(`${where}.manager must be a string or null`);
        manager = value.manager.trim() || null;
    }
    const timeout = value.timeout_min === undefined ? 45 : value.timeout_min;
    if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout <= 0) {
        throw invalid(`${where}.timeout_min must be a positive number`);
    }
    const heartbeat = value.heartbeat === undefined ? 0 : value.heartbeat;
    if (typeof heartbeat !== 'number' || !Number.isInteger(heartbeat) || heartbeat < 0) {
        throw invalid(`${where}.heartbeat must be 0 (off) or a positive whole number of minutes`);
    }
    const wake_on = parseWakeTriggersValue(value.wake_on, `${where}.wake_on`);
    let mcp: McpConfig | undefined;
    if (value.mcp !== undefined) {
        try {
            const parsed = validateMcpConfig(value.mcp, `${where}.mcp`);
            if (Object.keys(parsed).length) mcp = parsed;
        } catch (error) {
            throw invalid(error instanceof Error ? error.message : `${where}.mcp is invalid`);
        }
    }
    const instructions =
        value.instructions === undefined ? '' : requireString(value.instructions, `${where}.instructions`);
    return {
        name,
        role,
        runner,
        model,
        skills,
        manager,
        timeout_min: timeout,
        heartbeat,
        wake_on,
        ...(mcp ? { mcp } : {}),
        instructions,
    };
}

function parseTemplateSkill(value: unknown, index: number): TemplateSkill {
    const where = `skills[${index}]`;
    if (!isRecord(value)) throw invalid(`${where} must be an object`);
    const name = parseSkillNameValue(value.name, `${where}.name`);
    if (!isRecord(value.files)) throw invalid(`${where}.files must be an object of relative paths to text`);
    const files: Record<string, string> = {};
    let totalBytes = 0;
    const entries = Object.entries(value.files);
    if (entries.length > MAX_TEMPLATE_SKILL_FILES) {
        throw invalid(`${where}.files has too many files (max ${MAX_TEMPLATE_SKILL_FILES})`);
    }
    for (const [rawPath, rawText] of entries) {
        const rel = safeTemplatePath(rawPath, `${where}.files path`);
        if (typeof rawText !== 'string') throw invalid(`${where}.files["${rel}"] must be text`);
        if (rawText.includes('\0')) throw invalid(`${where}.files["${rel}"] must not contain NUL bytes`);
        const bytes = Buffer.byteLength(rawText, 'utf8');
        if (bytes > MAX_TEMPLATE_FILE_BYTES) {
            throw invalid(`${where}.files["${rel}"] is too large (max ${MAX_TEMPLATE_FILE_BYTES} bytes)`);
        }
        totalBytes += bytes;
        if (totalBytes > MAX_TEMPLATE_SKILL_BYTES) {
            throw invalid(`${where} is too large (max ${MAX_TEMPLATE_SKILL_BYTES} bytes)`);
        }
        if (Object.hasOwn(files, rel)) throw invalid(`${where}.files has duplicate path "${rel}"`);
        files[rel] = rawText;
    }
    if (!Object.hasOwn(files, 'SKILL.md')) throw invalid(`${where}.files must include SKILL.md`);
    try {
        const parsed = parseSkillText(files['SKILL.md'] as string, name, `${name}/SKILL.md`);
        if (parsed.name !== name) {
            throw invalid(`${where}.files["SKILL.md"] names "${parsed.name}" but the skill is "${name}"`);
        }
    } catch (error) {
        if (error instanceof Error && error.message.startsWith(`${where}`)) throw error;
        const message = error instanceof Error ? error.message : String(error);
        throw invalid(`${where}.files["SKILL.md"] is not a valid skill: ${message}`);
    }
    return { name, files };
}

function parseTemplateRoutine(value: unknown, index: number): TemplateRoutine {
    const where = `routines[${index}]`;
    if (!isRecord(value)) throw invalid(`${where} must be an object`);
    const name = requireNonEmpty(value.name, `${where}.name`);
    let cron: string;
    try {
        cron = validateRoutineCron(requireString(value.cron, `${where}.cron`));
    } catch (error) {
        if (isAppError(error)) throw invalid(`${where}.cron: ${error.message}`);
        throw invalid(`${where}.cron is invalid`);
    }
    let issueTemplate: TemplateRoutine['issueTemplate'];
    try {
        issueTemplate = normalizeRoutineTemplate(value.issueTemplate ?? value.issue_template);
    } catch (error) {
        if (error instanceof Error) throw invalid(`${where}.issueTemplate: ${error.message}`);
        throw invalid(`${where}.issueTemplate is invalid`);
    }
    let assignee: string | null = null;
    if (value.assignee !== undefined && value.assignee !== null) {
        if (typeof value.assignee !== 'string') throw invalid(`${where}.assignee must be a string or null`);
        assignee = value.assignee.trim() || null;
    }
    let enabled = true;
    if (value.enabled !== undefined) {
        if (typeof value.enabled !== 'boolean') throw invalid(`${where}.enabled must be true or false`);
        enabled = value.enabled;
    }
    return { name, cron, issueTemplate, assignee, enabled };
}

function parseTemplateBudget(value: unknown, index: number): TemplateBudget {
    const where = `budgets[${index}]`;
    if (!isRecord(value)) throw invalid(`${where} must be an object`);
    if (value.scope !== 'project' && value.scope !== 'agent') {
        throw invalid(`${where}.scope must be "project" or "agent"`);
    }
    const target = requireNonEmpty(value.target, `${where}.target`);
    const cap = value.monthlyCapUsd;
    if (typeof cap !== 'number' || !Number.isFinite(cap) || cap <= 0) {
        throw invalid(`${where}.monthlyCapUsd must be a positive number`);
    }
    let enabled = true;
    if (value.enabled !== undefined) {
        if (typeof value.enabled !== 'boolean') throw invalid(`${where}.enabled must be true or false`);
        enabled = value.enabled;
    }
    return { scope: value.scope, target, monthlyCapUsd: cap, enabled };
}

function parseTemplatePolicy(value: unknown): Record<string, string[]> {
    try {
        return validatePolicy(value, 'policy');
    } catch (error) {
        if (error instanceof Error) throw invalid(error.message);
        throw invalid('policy is invalid');
    }
}

/**
 * Validate a template value and return its canonical shape. Unknown keys
 * (including any accidental secret fields) are dropped.
 */
export function parseProjectTemplate(value: unknown): ProjectTemplate {
    if (!isRecord(value)) throw invalid('template must be a JSON object');
    if (value.version !== TEMPLATE_VERSION) {
        throw invalid(`unsupported template version ${JSON.stringify(value.version)} (expected ${TEMPLATE_VERSION})`);
    }
    if (!Array.isArray(value.agents)) throw invalid('template.agents must be a list');
    if (!Array.isArray(value.skills)) throw invalid('template.skills must be a list');
    if (!Array.isArray(value.routines)) throw invalid('template.routines must be a list');
    if (!Array.isArray(value.budgets)) throw invalid('template.budgets must be a list');

    const agents = value.agents.map((agent, index) => parseTemplateAgent(agent, index));
    const agentNames = new Set<string>();
    for (const agent of agents) {
        if (agentNames.has(agent.name)) throw invalid(`template has duplicate agent "${agent.name}"`);
        agentNames.add(agent.name);
    }

    const skills = value.skills.map((skill, index) => parseTemplateSkill(skill, index));
    const skillNames = new Set<string>();
    for (const skill of skills) {
        if (skillNames.has(skill.name)) throw invalid(`template has duplicate skill "${skill.name}"`);
        skillNames.add(skill.name);
    }

    const routines = value.routines.map((routine, index) => parseTemplateRoutine(routine, index));
    const routineNames = new Set<string>();
    for (const routine of routines) {
        if (routineNames.has(routine.name)) throw invalid(`template has duplicate routine "${routine.name}"`);
        routineNames.add(routine.name);
    }

    const policy = parseTemplatePolicy(value.policy);

    const budgets = value.budgets.map((budget, index) => parseTemplateBudget(budget, index));
    const budgetKeys = new Set<string>();
    for (const budget of budgets) {
        const key = budget.scope === 'project' ? `project:${budget.target}` : `agent:${budget.target}`;
        if (budgetKeys.has(key)) throw invalid(`template has duplicate budget for ${budget.scope} ${budget.target}`);
        budgetKeys.add(key);
    }

    let exportedAt: string | undefined;
    if (value.exportedAt !== undefined) {
        if (typeof value.exportedAt !== 'string') throw invalid('template.exportedAt must be a string');
        exportedAt = value.exportedAt;
    }
    let project: string | undefined;
    if (value.project !== undefined) {
        if (typeof value.project !== 'string') throw invalid('template.project must be a string');
        project = value.project.trim() || undefined;
    }

    return {
        version: TEMPLATE_VERSION,
        ...(exportedAt ? { exportedAt } : {}),
        ...(project ? { project } : {}),
        agents,
        skills,
        routines,
        policy,
        budgets,
    };
}

// ---------------------------------------------------------------- export

function collectTextFiles(root: string): Record<string, string> {
    const files: Record<string, string> = {};
    const visit = (dir: string, prefix: string) => {
        const readEntries = () => {
            try {
                return readdirSync(dir, { withFileTypes: true });
            } catch (error) {
                logger.warn(
                    { dir, error: error instanceof Error ? error.message : String(error) },
                    '[Templates] skipped unreadable skill folder'
                );
                return null;
            }
        };
        const entries = readEntries();
        if (!entries) return;
        for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
            if (entry.name === '.git') continue;
            const full = join(dir, entry.name);
            const relRaw = prefix ? `${prefix}/${entry.name}` : entry.name;
            // Symlinks could point outside the repo; templates carry plain files only.
            if (entry.isSymbolicLink()) continue;
            if (entry.isDirectory()) {
                visit(full, relRaw);
                continue;
            }
            if (!entry.isFile()) continue;
            let rel: string;
            try {
                rel = safeTemplatePath(relRaw, 'skill file path');
            } catch (error) {
                logger.warn(
                    { file: full, error: error instanceof Error ? error.message : String(error) },
                    '[Templates] skipped skill file with unsafe path'
                );
                continue;
            }
            let info: ReturnType<typeof statSync>;
            try {
                info = statSync(full);
            } catch {
                continue;
            }
            if (info.size > MAX_TEMPLATE_FILE_BYTES) {
                logger.warn({ file: full, bytes: info.size }, '[Templates] skipped large skill file');
                continue;
            }
            let buffer: Buffer;
            try {
                buffer = readFileSync(full);
            } catch {
                continue;
            }
            if (buffer.includes(0)) {
                logger.warn({ file: full }, '[Templates] skipped binary skill file');
                continue;
            }
            let text: string;
            try {
                text = utf8Decoder.decode(buffer);
            } catch {
                logger.warn({ file: full }, '[Templates] skipped non-UTF-8 skill file');
                continue;
            }
            files[rel] = text;
        }
    };
    visit(root, '');
    return files;
}

function exportedSkills(projectPath: string, agents: TemplateAgent[]): TemplateSkill[] {
    const found = new Map<string, TemplateSkill>();
    const repoRoot = join(projectPath, '.akoso', 'skills');
    if (existsSync(repoRoot) && statSync(repoRoot).isDirectory()) {
        const dirs = readdirSync(repoRoot, { withFileTypes: true })
            .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
            .sort((a, b) => a.name.localeCompare(b.name));
        for (const dir of dirs) {
            try {
                assertSkillName(dir.name);
            } catch {
                logger.warn({ dir: join(repoRoot, dir.name) }, '[Templates] skipped skill folder with an unsafe name');
                continue;
            }
            const skillDir = join(repoRoot, dir.name);
            const skillFile = join(skillDir, 'SKILL.md');
            if (!existsSync(skillFile)) {
                logger.warn({ dir: skillDir }, '[Templates] skipped skill folder without SKILL.md');
                continue;
            }
            try {
                const parsed = parseSkillText(readFileSync(skillFile, 'utf8'), dir.name, `${dir.name}/SKILL.md`);
                if (found.has(parsed.name)) continue;
                const files = collectTextFiles(skillDir);
                if (!Object.hasOwn(files, 'SKILL.md')) continue;
                found.set(parsed.name, { name: parsed.name, files });
            } catch (error) {
                logger.warn(
                    { dir: skillDir, error: error instanceof Error ? error.message : String(error) },
                    '[Templates] skipped invalid repo skill'
                );
            }
        }
    }

    const skills = newSkillsService();
    for (const agent of agents) {
        for (const name of agent.skills) {
            if (found.has(name)) continue;
            try {
                const resolved = skills.resolve(name, projectPath);
                if (!resolved || found.has(resolved.name)) continue;
                const files = collectTextFiles(resolved.path);
                if (!Object.hasOwn(files, 'SKILL.md')) continue;
                found.set(resolved.name, { name: resolved.name, files });
            } catch (error) {
                logger.warn(
                    { skill: name, error: error instanceof Error ? error.message : String(error) },
                    '[Templates] skipped invalid referenced skill'
                );
            }
        }
    }
    return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function exportedAgents(projectPath: string): TemplateAgent[] {
    const files = readAgentFiles(projectPath);
    const out: TemplateAgent[] = files.map((file: AgentFile) => ({
        name: file.name,
        role: file.role,
        runner: file.runner,
        model: file.model,
        skills: [...file.skills],
        manager: file.manager,
        timeout_min: file.timeout_min,
        heartbeat: file.heartbeat_min,
        wake_on: [...file.wake_triggers],
        ...(Object.keys(file.mcp).length ? { mcp: file.mcp } : {}),
        instructions: file.instructions,
    }));
    const config = loadProject(projectPath);
    const names = new Set(out.map((agent) => agent.name));
    const roles = new Set(out.map((agent) => agent.role));
    for (const [role, spec] of Object.entries(config.agents)) {
        if (roles.has(role) || names.has(role)) continue;
        out.push({
            name: role,
            role,
            runner: spec.runner,
            model: spec.model,
            skills: [],
            manager: null,
            timeout_min: spec.timeout_min,
            heartbeat: 0,
            wake_on: [],
            instructions: '',
        });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Export one project's team/config as a canonical, secret-free template. */
export function exportProjectTemplate(input: ExportTemplateInput): ProjectTemplate {
    const { db, project } = input;
    const config = loadProject(project.path);
    const agents = exportedAgents(project.path);
    const skills = exportedSkills(project.path, agents);

    const routines = newRoutineRepository({ DB: db })
        .list({ project: project.name })
        .map((routine) => ({
            name: routine.name,
            cron: routine.cron,
            issueTemplate: {
                title: routine.issueTemplate.title,
                body: routine.issueTemplate.body,
                acceptance: [...routine.issueTemplate.acceptance],
                labels: [...routine.issueTemplate.labels],
                priority: routine.issueTemplate.priority,
            },
            assignee: routine.assignee,
            enabled: routine.enabled,
        }));

    const agentNames = new Set(agents.map((agent) => agent.name));
    const budgets = newBudgetRepository({ DB: db })
        .list()
        .filter(
            (budget) =>
                (budget.scope === 'project' && budget.target === project.name) ||
                (budget.scope === 'agent' && agentNames.has(budget.target))
        )
        .map((budget) => ({
            scope: budget.scope as 'project' | 'agent',
            target: budget.scope === 'project' ? project.name : budget.target,
            monthlyCapUsd: budget.monthlyCapUsd,
            enabled: budget.enabled,
        }))
        .sort((a, b) => a.scope.localeCompare(b.scope) || a.target.localeCompare(b.target));

    return {
        version: TEMPLATE_VERSION,
        exportedAt: nowIso(),
        project: project.name,
        agents,
        skills,
        routines,
        policy: { ...config.policy },
        budgets,
    };
}

// ---------------------------------------------------------------- import

/** Import a template into a project, overwriting agents/skills/routines/policy/budgets by name. */
export function importProjectTemplate(input: ImportTemplateInput): TemplateImportResult {
    const template = parseProjectTemplate(input.template);
    const { db, project } = input;
    const actor = input.actor ?? null;
    const action = input.action ?? 'import template';
    const message = input.message ?? `imported template into ${project.name}`;
    const writeOptions = { history: input.history, actor, project: project.name, action, message };

    const projectBudgets = template.budgets.filter((budget) => budget.scope === 'project');
    if (projectBudgets.length > 1) {
        throw invalid('template has more than one project budget');
    }

    // Validate serialized agents before touching the filesystem.
    const agentFiles = template.agents.map((agent) => {
        const text = formatAgentFile({
            role: agent.role,
            runner: agent.runner,
            model: agent.model,
            skills: agent.skills,
            manager: agent.manager,
            timeout_min: agent.timeout_min,
            heartbeat_min: agent.heartbeat,
            wake_triggers: agent.wake_on,
            mcp: agent.mcp,
            instructions: agent.instructions,
        });
        try {
            parseAgentText(text, agent.name, `.akoso/agents/${agent.name}.md`);
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            throw invalid(`agent "${agent.name}": ${detail}`);
        }
        return { name: agent.name, text };
    });

    // Agents: write markdown files (recording config history) then sync the agents table.
    for (const file of agentFiles) {
        writeAgentFileContent(project.path, `.akoso/agents/${file.name}.md`, file.text, writeOptions);
    }
    if (agentFiles.length) {
        newAgentService({ agents: newAgentRepository({ DB: db }) }).sync({ name: project.name, path: project.path });
    }

    // Skills: replace `.akoso/skills/<name>/` with the template's text files.
    const skillsRoot = resolve(project.path, '.akoso', 'skills');
    for (const skill of template.skills) {
        const dest = resolve(skillsRoot, skill.name);
        const relCheck = relative(skillsRoot, dest);
        if (!relCheck || relCheck.startsWith('..') || isAbsolute(relCheck)) {
            throw invalid(`skill "${skill.name}" escapes the project skills folder`);
        }
        rmSync(dest, { recursive: true, force: true });
        mkdirSync(dest, { recursive: true });
        for (const [relPath, text] of Object.entries(skill.files)) {
            const safe = safeTemplatePath(relPath, `skill "${skill.name}" file`);
            const full = resolve(dest, ...safe.split('/'));
            const inside = relative(dest, full);
            if (!inside || inside.startsWith('..') || isAbsolute(inside)) {
                throw invalid(`skill "${skill.name}" file "${safe}" escapes the skill folder`);
            }
            mkdirSync(dirname(full), { recursive: true });
            writeFileAtomic(full, text);
            try {
                chmodSync(full, 0o644);
            } catch {
                /* mode is best effort on Windows */
            }
        }
    }

    // Routines: upsert by name; webhook secrets are always freshly generated.
    const routinesRepo = newRoutineRepository({ DB: db });
    const routines = newRoutineService({
        routines: routinesRepo,
        issue: newIssueRepository({ DB: db }),
        activity: newActivityRepository({ DB: db }),
    });
    const created: string[] = [];
    const updated: string[] = [];
    for (const routine of template.routines) {
        const existing = routinesRepo.list({ project: project.name, name: routine.name })[0];
        if (existing) {
            routines.update(
                existing.id,
                {
                    cron: routine.cron,
                    issueTemplate: routine.issueTemplate,
                    assignee: routine.assignee,
                    enabled: routine.enabled,
                    rotateSecret: true,
                },
                actor
            );
            updated.push(routine.name);
        } else {
            routines.create(
                {
                    project: project.name,
                    name: routine.name,
                    cron: routine.cron,
                    issueTemplate: routine.issueTemplate,
                    assignee: routine.assignee,
                    enabled: routine.enabled,
                    createdBy: actor,
                },
                actor
            );
            created.push(routine.name);
        }
    }

    // Policy: replace the project's policy through the normal config writer (records history).
    setConfigKey(project.path, 'policy', template.policy, writeOptions);

    // Budgets: project budget targets the destination project; agent budgets keep their agent target.
    const budgetService = newBudgetServiceFromDb({ DB: db });
    const importedBudgets: TemplateBudget[] = [];
    for (const budget of template.budgets) {
        const target = budget.scope === 'project' ? project.name : budget.target;
        budgetService.set(
            {
                scope: budget.scope,
                target,
                monthlyCapUsd: budget.monthlyCapUsd,
                enabled: budget.enabled,
            },
            actor
        );
        importedBudgets.push({ ...budget, target });
    }

    const result: TemplateImportResult = {
        project: project.name,
        agents: agentFiles.map((file) => file.name),
        skills: template.skills.map((skill) => skill.name),
        routines: { created, updated },
        budgets: importedBudgets,
        policy: template.policy,
        counts: {
            agents: agentFiles.length,
            skills: template.skills.length,
            routines: created.length + updated.length,
            budgets: importedBudgets.length,
            policy: Object.keys(template.policy).length,
        },
    };

    newActivityRepository({ DB: db }).create({
        project: project.name,
        actor,
        kind: 'template.imported',
        message: `imported template: ${result.counts.agents} agent(s), ${result.counts.skills} skill(s), ${result.counts.routines} routine(s), ${result.counts.budgets} budget(s), ${result.counts.policy} policy label(s)`,
        data: {
            agents: result.agents,
            skills: result.skills,
            routines: result.routines,
            budgets: importedBudgets,
            policyLabels: Object.keys(template.policy),
        },
    });

    return result;
}

// ---------------------------------------------------------------- global library

function assertLibraryName(raw: string): string {
    const name = String(raw ?? '').trim();
    if (!name || !LIBRARY_NAME.test(name)) {
        throw invalid(`invalid template name "${raw}": use letters, digits, . _ - (max 64 characters)`);
    }
    return name;
}

export function templateLibraryPath(name: string): string {
    return join(templatesDir(), `${assertLibraryName(name)}${TEMPLATE_FILE_EXT}`);
}

export function templateCounts(template: ProjectTemplate): TemplateLibrarySummary['counts'] {
    return {
        agents: template.agents.length,
        skills: template.skills.length,
        routines: template.routines.length,
        budgets: template.budgets.length,
        policy: Object.keys(template.policy).length,
    };
}

export function templateSummary(name: string, template: ProjectTemplate): TemplateLibrarySummary {
    return {
        name,
        version: template.version,
        exportedAt: template.exportedAt ?? null,
        project: template.project ?? null,
        counts: templateCounts(template),
    };
}

/** Summaries of valid templates in `<config>/templates/*.json`. */
export function listTemplateLibrary(): TemplateLibrarySummary[] {
    const root = templatesDir();
    if (!existsSync(root) || !statSync(root).isDirectory()) return [];
    const out: TemplateLibrarySummary[] = [];
    const entries = readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(TEMPLATE_FILE_EXT) && !entry.name.startsWith('.'))
        .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
        const name = entry.name.slice(0, -TEMPLATE_FILE_EXT.length);
        try {
            const parsed = parseProjectTemplate(JSON.parse(readFileSync(join(root, entry.name), 'utf8')));
            out.push(templateSummary(name, parsed));
        } catch (error) {
            logger.warn(
                { file: join(root, entry.name), error: error instanceof Error ? error.message : String(error) },
                '[Templates] skipped invalid template library file'
            );
        }
    }
    return out;
}

/** Validate, canonicalize and write a template to `<config>/templates/<name>.json`. */
export function saveTemplateToLibrary(name: string, value: unknown): TemplateLibrarySummary {
    const safeName = assertLibraryName(name);
    const template = parseProjectTemplate(value);
    writeJsonAtomic(templateLibraryPath(safeName), template);
    return templateSummary(safeName, template);
}

/** Read one template from the global library. */
export function readTemplateFromLibrary(name: string): ProjectTemplate {
    const safeName = assertLibraryName(name);
    const path = templateLibraryPath(safeName);
    if (!existsSync(path)) throw appError('template/not-found', `no template "${safeName}" in the library`);
    let parsed: unknown;
    try {
        parsed = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
        throw invalid(`template "${safeName}" in the library is not valid JSON`);
    }
    try {
        return parseProjectTemplate(parsed);
    } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw invalid(`template "${safeName}" in the library is invalid: ${detail}`);
    }
}
