/**
 * Skills manager (T31): the shared SKILL.md library at `<config>/skills/`,
 * per-repo `.akoso/skills/`, add/remove/list/resolve operations, and the
 * temporary sync of an agent's skills into the directory its runner reads
 * (e.g. `.claude/skills/` in a worktree) for the duration of a run.
 */

import { randomUUID } from 'node:crypto';
import {
    appendFileSync,
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmdirSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { appError, expand, logger, runSync, skillsDir as sharedSkillsDir } from '@akoso/shared';
import type {
    AddSkillInput,
    ListSkillsInput,
    ParsedSkill,
    Skill,
    SkillSource,
    SkillSyncHandle,
    SkillSyncInput,
    SkillsService,
    SkillsServiceInput,
} from '../types/skills';
import { REPO_SKILLS_DIR, SKILL_FILE } from '../types/skills';

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Reject empty names, path separators and traversal before touching the filesystem. */
export function assertSkillName(name: string): string {
    const trimmed = name.trim();
    if (!trimmed || !SAFE_NAME.test(trimmed) || trimmed === '.' || trimmed === '..') {
        throw appError(
            'skills/invalid',
            `invalid skill name "${name}": use letters, digits, . _ - (no path separators)`
        );
    }
    return trimmed;
}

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

function parseFrontmatterBlock(lines: string[], end: number, source: string): Record<string, string> {
    const values: Record<string, string> = {};
    for (let i = 1; i < end; i++) {
        const raw = lines[i] ?? '';
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        // Nested YAML (metadata blocks) and list items are tolerated; only
        // top-level string keys are read.
        if (/^\s/.test(raw) || line.startsWith('-')) continue;
        const colon = line.indexOf(':');
        if (colon <= 0) throw appError('skills/invalid', `${source}: line ${i + 1}: expected "key: value"`);
        const key = line.slice(0, colon).trim();
        if (!key) throw appError('skills/invalid', `${source}: line ${i + 1}: missing key`);
        if (Object.hasOwn(values, key)) {
            throw appError('skills/invalid', `${source}: line ${i + 1}: duplicate key "${key}"`);
        }
        const rest = line.slice(colon + 1).trim();
        if (/^[|>][-+]?$/.test(rest)) {
            const folded = rest.startsWith('>');
            const parts: string[] = [];
            let j = i + 1;
            for (; j < end; j++) {
                const inner = lines[j] ?? '';
                if (!inner.trim()) {
                    parts.push('');
                    continue;
                }
                if (!/^\s/.test(inner)) break;
                parts.push(inner.trim());
            }
            const joined = folded ? parts.filter(Boolean).join(' ') : parts.join('\n').trim();
            values[key] = joined;
            i = j - 1;
            continue;
        }
        values[key] = unquote(rest);
    }
    return values;
}

/**
 * Parse a SKILL.md's optional YAML frontmatter (`name`, `description`, plus
 * any other flat keys) and markdown body. Missing frontmatter uses
 * `fallbackName`; malformed frontmatter is an error with the file name.
 */
export function parseSkillText(text: string, fallbackName?: string, source = SKILL_FILE): ParsedSkill {
    const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const lines = normalized.split('\n');
    let frontmatter: Record<string, string> = {};
    let bodyStart = 0;
    if (lines[0]?.trim() === '---') {
        let end = -1;
        for (let i = 1; i < lines.length; i++) {
            if (lines[i]?.trim() === '---') {
                end = i;
                break;
            }
        }
        if (end < 0) throw appError('skills/invalid', `${source}: frontmatter is not closed with ---`);
        frontmatter = parseFrontmatterBlock(lines, end, source);
        bodyStart = end + 1;
    }
    const rawName = frontmatter.name?.trim() ?? '';
    let name: string;
    if (rawName) name = assertSkillName(rawName);
    else if (fallbackName) name = assertSkillName(fallbackName);
    else throw appError('skills/invalid', `${source}: missing frontmatter (the file must start with --- and name it)`);
    const description = (frontmatter.description ?? '').trim();
    const body = lines.slice(bodyStart).join('\n').trim();
    return { name, description, frontmatter, body };
}

function parseSkillFile(file: string, fallbackName: string): ParsedSkill {
    let text: string;
    try {
        text = readFileSync(file, 'utf8');
    } catch (error) {
        throw appError(
            'skills/invalid',
            `could not read ${file}: ${error instanceof Error ? error.message : String(error)}`
        );
    }
    return parseSkillText(text, fallbackName, file);
}

function scanRoot(root: string, source: SkillSource, project?: string): Skill[] {
    if (!existsSync(root) || !statSync(root).isDirectory()) return [];
    const entries = readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
        .sort((a, b) => a.name.localeCompare(b.name));
    const seen = new Set<string>();
    const out: Skill[] = [];
    for (const entry of entries) {
        const dir = join(root, entry.name);
        const file = join(dir, SKILL_FILE);
        if (!SAFE_NAME.test(entry.name)) {
            logger.warn({ skillDir: dir }, '[Skills] skipped folder with an unsafe name');
            continue;
        }
        if (!existsSync(file)) {
            logger.warn({ skillDir: dir }, '[Skills] skipped folder without SKILL.md');
            continue;
        }
        try {
            const parsed = parseSkillFile(file, entry.name);
            if (seen.has(parsed.name)) {
                logger.warn({ skillDir: dir, name: parsed.name }, '[Skills] skipped duplicate skill name');
                continue;
            }
            seen.add(parsed.name);
            out.push({
                name: parsed.name,
                description: parsed.description,
                path: dir,
                source,
                ...(project ? { project } : {}),
                frontmatter: parsed.frontmatter,
            });
        } catch (error) {
            logger.warn(
                { skillDir: dir, error: error instanceof Error ? error.message : String(error) },
                '[Skills] skipped invalid skill'
            );
        }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
}

function resolveShared(root: string, name: string): Skill | undefined {
    return scanRoot(root, 'shared').find((skill) => skill.name === name);
}

/** Validate a runner skills folder is relative and stays inside the working directory. */
export function safeSkillsDir(cwd: string, skillsDir: string): { root: string; relative: string } {
    const raw = skillsDir.trim();
    if (!raw || isAbsolute(raw) || /^[A-Za-z]:[\\/]/.test(raw) || /^[\\/]/.test(raw)) {
        throw appError(
            'skills/invalid',
            `runner skillsDir must be a relative folder inside the working directory (got "${skillsDir}")`
        );
    }
    const parts = raw.split(/[\\/]+/);
    if (parts.some((part) => !part || part === '.' || part === '..')) {
        throw appError('skills/invalid', `runner skillsDir must not contain "." or ".." segments (got "${skillsDir}")`);
    }
    const base = resolve(cwd);
    const root = resolve(base, ...parts);
    const rel = relative(base, root);
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        throw appError('skills/invalid', `runner skillsDir escapes the working directory: ${skillsDir}`);
    }
    return { root, relative: parts.join('/') };
}

function isGitUrl(source: string): boolean {
    if (/^[A-Za-z]:[\\/]/.test(source)) return false;
    return /^(?:https?|ssh|git|file):\/\//i.test(source) || /^git@[^:\s]+:.+/.test(source);
}

function findSkillFolder(path: string, original: string): string {
    const info = statSync(path);
    if (info.isFile()) {
        if (basename(path) !== SKILL_FILE) {
            throw appError(
                'skills/invalid',
                `skill source must be a folder with ${SKILL_FILE} or a ${SKILL_FILE} file: ${original}`
            );
        }
        return dirname(path);
    }
    if (!info.isDirectory()) {
        throw appError('skills/invalid', `skill source is not a folder: ${original}`);
    }
    if (existsSync(join(path, SKILL_FILE))) return path;
    const children = readdirSync(path, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
        .map((entry) => join(path, entry.name))
        .filter((child) => existsSync(join(child, SKILL_FILE)));
    if (children.length === 1) return children[0] as string;
    if (children.length > 1) {
        throw appError(
            'skills/invalid',
            `several skill folders found in ${original}; point at one folder or its ${SKILL_FILE}`
        );
    }
    throw appError('skills/invalid', `no ${SKILL_FILE} found in ${original}`);
}

function rewriteSkillName(file: string, name: string): void {
    const text = readFileSync(file, 'utf8')
        .replace(/^\uFEFF/, '')
        .replace(/\r\n?/g, '\n');
    const lines = text.split('\n');
    if (lines[0]?.trim() === '---') {
        let end = -1;
        for (let i = 1; i < lines.length; i++) {
            if (lines[i]?.trim() === '---') {
                end = i;
                break;
            }
        }
        if (end > 0) {
            let replaced = false;
            const output = lines.map((line, index) => {
                if (index > 0 && index < end && !/^\s/.test(line) && /^name\s*:/.test(line.trim())) {
                    replaced = true;
                    return `name: ${name}`;
                }
                return line;
            });
            if (!replaced) output.splice(1, 0, `name: ${name}`);
            writeFileSync(file, output.join('\n'));
            return;
        }
    }
    writeFileSync(file, `---\nname: ${name}\n---\n\n${text.trimStart()}`);
}

function copySkillFolder(from: string, to: string): void {
    cpSync(from, to, {
        recursive: true,
        dereference: true,
        filter: (source) => {
            const rel = relative(from, source);
            if (!rel) return true;
            return !rel.split(sep).includes('.git');
        },
    });
}

function gitExcludePath(cwd: string): string | null {
    const result = runSync(['git', '-C', cwd, 'rev-parse', '--git-path', 'info/exclude'], { timeoutMs: 15_000 });
    if (result.code !== 0) return null;
    const raw = result.stdout.trim();
    if (!raw) return null;
    return isAbsolute(raw) ? raw : resolve(cwd, raw);
}

interface ExcludeBlock {
    path: string;
    chunk: string;
}

function addGitExcludes(cwd: string, targets: string[]): ExcludeBlock | null {
    const path = gitExcludePath(cwd);
    if (!path) return null;
    const patterns = targets
        .map((target) => {
            const rel = relative(cwd, target).split(sep).join('/');
            return rel && !rel.startsWith('..') ? `/${rel.replace(/\/$/, '')}/` : '';
        })
        .filter(Boolean);
    if (!patterns.length) return null;
    try {
        const previous = existsSync(path) ? readFileSync(path, 'utf8') : '';
        const separator = previous && !previous.endsWith('\n') ? '\n' : '';
        const marker = `# akoso skills ${randomUUID()}`;
        const chunk = `${separator}${marker}\n${patterns.join('\n')}\n`;
        mkdirSync(dirname(path), { recursive: true });
        appendFileSync(path, chunk);
        return { path, chunk };
    } catch {
        return null;
    }
}

function removeGitExcludes(block: ExcludeBlock | null): void {
    if (!block) return;
    try {
        if (!existsSync(block.path)) return;
        const current = readFileSync(block.path, 'utf8');
        const next = current.includes(block.chunk)
            ? current.replace(block.chunk, '')
            : current.replace(`\n${block.chunk}`, '');
        writeFileSync(block.path, next);
    } catch {
        // Excludes are best effort; never fail a finished run for cleanup.
    }
}

/** Build the skills service over the user's config directory. */
export function newSkillsService(input: SkillsServiceInput = {}): SkillsService {
    const sharedRoot = (): string => input.sharedDir ?? sharedSkillsDir();

    function discoverRoot(root: string, source: SkillSource, project?: string): Skill[] {
        return scanRoot(root, source, project);
    }

    function list(options: ListSkillsInput = {}): Skill[] {
        const shared = discoverRoot(sharedRoot(), 'shared');
        const repo: Skill[] = [];
        const overrides = new Map<string, string[]>();
        for (const ref of options.projects ?? []) {
            const found = discoverRoot(join(expand(ref.path), REPO_SKILLS_DIR), 'repo', ref.name);
            for (const skill of found) {
                repo.push(skill);
                const names = overrides.get(skill.name) ?? [];
                if (!names.includes(ref.name)) names.push(ref.name);
                overrides.set(skill.name, names);
            }
        }
        const ordered = [...shared]
            .map((skill) => {
                const by = overrides.get(skill.name);
                return by ? { ...skill, overriddenBy: [...by].sort() } : skill;
            })
            .sort((a, b) => a.name.localeCompare(b.name));
        repo.sort((a, b) => (a.project ?? '').localeCompare(b.project ?? '') || a.name.localeCompare(b.name));
        return [...ordered, ...repo];
    }

    function resolve(name: string, projectPath?: string): Skill | undefined {
        const safe = assertSkillName(name);
        if (projectPath) {
            const repo = discoverRoot(join(expand(projectPath), REPO_SKILLS_DIR), 'repo').find(
                (skill) => skill.name === safe
            );
            if (repo) return repo;
        }
        return resolveShared(sharedRoot(), safe);
    }

    function add(options: AddSkillInput): Skill {
        const source = options.source?.trim() ?? '';
        if (!source) throw appError('skills/invalid', 'a skill path or git URL is required');
        const tempRoots: string[] = [];
        try {
            let sourceRoot: string;
            if (isGitUrl(source)) {
                const tempRoot = mkdtempSync(join(tmpdir(), 'akoso-skill-git-'));
                tempRoots.push(tempRoot);
                const cloneDir = join(tempRoot, 'repo');
                const result = runSync(['git', 'clone', '--depth', '1', source, cloneDir], {
                    env: { GIT_TERMINAL_PROMPT: '0' },
                    timeoutMs: 120_000,
                });
                if (result.code !== 0) {
                    const detail = (result.stderr || result.stdout).trim();
                    throw appError(
                        'skills/git',
                        `could not clone ${source}: ${detail || `git exited with code ${result.code}`}`
                    );
                }
                rmSync(join(cloneDir, '.git'), { recursive: true, force: true });
                sourceRoot = findSkillFolder(cloneDir, source);
            } else {
                const path = expand(source);
                if (!existsSync(path)) throw appError('skills/not-found', `skill source not found: ${source}`);
                sourceRoot = findSkillFolder(path, source);
            }
            const file = join(sourceRoot, SKILL_FILE);
            const parsed = parseSkillFile(file, basename(sourceRoot));
            const chosenName =
                options.name !== undefined
                    ? assertSkillName(options.name)
                    : assertSkillName(parsed.name || basename(sourceRoot));
            const root = sharedRoot();
            mkdirSync(root, { recursive: true });
            const dest = join(root, chosenName);
            const existed = existsSync(dest);
            if (existed && !options.force) {
                throw appError(
                    'skills/exists',
                    `skill "${chosenName}" already exists at ${dest}; pass --force to replace it`
                );
            }
            const stagingRoot = mkdtempSync(join(tmpdir(), 'akoso-skill-stage-'));
            tempRoots.push(stagingRoot);
            const staged = join(stagingRoot, chosenName);
            copySkillFolder(sourceRoot, staged);
            if (chosenName !== parsed.name) rewriteSkillName(join(staged, SKILL_FILE), chosenName);
            if (existsSync(dest)) rmSync(dest, { recursive: true, force: true });
            try {
                renameSync(staged, dest);
            } catch {
                copySkillFolder(staged, dest);
            }
            const stored = parseSkillFile(join(dest, SKILL_FILE), chosenName);
            return {
                name: chosenName,
                description: stored.description,
                path: dest,
                source: 'shared',
                frontmatter: stored.frontmatter,
            };
        } finally {
            for (const temp of tempRoots) rmSync(temp, { recursive: true, force: true });
        }
    }

    function remove(name: string): Skill {
        const safe = assertSkillName(name);
        const root = sharedRoot();
        const dir = join(root, safe);
        if (!existsSync(dir) || !statSync(dir).isDirectory() || !existsSync(join(dir, SKILL_FILE))) {
            throw appError('skills/not-found', `no shared skill "${safe}" in ${root}`);
        }
        let description = '';
        let frontmatter: Record<string, string> | undefined;
        try {
            const parsed = parseSkillFile(join(dir, SKILL_FILE), safe);
            description = parsed.description;
            frontmatter = parsed.frontmatter;
        } catch {
            // Still allow removing a broken folder from the library.
        }
        rmSync(dir, { recursive: true, force: true });
        return {
            name: safe,
            description,
            path: dir,
            source: 'shared',
            ...(frontmatter ? { frontmatter } : {}),
        };
    }

    return { sharedDir: sharedRoot, list, resolve, add, remove };
}

/** Module-level helpers used by core run plumbing. */
export function listSkills(input: ListSkillsInput = {}): Skill[] {
    return newSkillsService().list(input);
}

export function resolveSkill(name: string, projectPath?: string): Skill | undefined {
    return newSkillsService().resolve(name, projectPath);
}

export function addSkill(input: AddSkillInput): Skill {
    return newSkillsService().add(input);
}

export function removeSkill(name: string): Skill {
    return newSkillsService().remove(name);
}

interface BackupEntry {
    target: string;
    backup: string | null;
}

function findGitRepoRoot(cwd: string): boolean {
    return gitExcludePath(cwd) !== null;
}

/**
 * Place an agent's skills into `<cwd>/<runner.skillsDir>/<name>/` for one
 * run. Returns a handle whose `restore()` puts pre-existing paths back and
 * removes everything this call created. Returns null when the agent has no
 * skills or its runner declares no skillsDir.
 */
export function syncSkillsForAgent(input: SkillSyncInput): SkillSyncHandle | null {
    const names = [...new Set((input.agent.skills ?? []).map((name) => name.trim()).filter((name) => Boolean(name)))];
    if (!names.length) return null;
    const rawDir = input.runner.skillsDir?.trim();
    if (!rawDir) return null;
    const { root } = safeSkillsDir(input.cwd, rawDir);
    const projectPath = input.projectPath ?? input.cwd;
    const resolved = names.map((name) => {
        const safe = assertSkillName(name);
        const skill = resolveSkill(safe, projectPath);
        if (!skill) {
            throw appError(
                'skills/not-found',
                `skill "${safe}" requested by agent "${input.agent.name ?? 'agent'}" was not found in ${expand(projectPath)}/${REPO_SKILLS_DIR} or ${sharedSkillsDir()}`
            );
        }
        return skill;
    });

    const cwd = resolve(input.cwd);
    const createdDirs: string[] = [];
    const backups: BackupEntry[] = [];
    let backupRoot: string | null = null;
    let excludeBlock: ExcludeBlock | null = null;
    const targets: string[] = [];

    const ensureDir = (dir: string) => {
        const missing: string[] = [];
        let current = dir;
        while (!existsSync(current) && current !== cwd && current.startsWith(cwd + sep)) {
            missing.push(current);
            current = dirname(current);
        }
        mkdirSync(dir, { recursive: true });
        for (const added of missing.reverse()) createdDirs.push(added);
    };

    const restore = () => {
        for (const entry of [...backups].reverse()) {
            try {
                if (existsSync(entry.target)) rmSync(entry.target, { recursive: true, force: true });
                if (entry.backup && existsSync(entry.backup)) {
                    mkdirSync(dirname(entry.target), { recursive: true });
                    try {
                        renameSync(entry.backup, entry.target);
                    } catch {
                        copySkillFolder(entry.backup, entry.target);
                    }
                }
            } catch (error) {
                logger.warn(
                    { target: entry.target, error: error instanceof Error ? error.message : String(error) },
                    '[Skills] could not restore skill target'
                );
            }
        }
        for (const dir of [...createdDirs].reverse()) {
            try {
                rmdirSync(dir);
            } catch {
                // Not empty (something the agent wrote there) or already gone.
            }
        }
        if (backupRoot) rmSync(backupRoot, { recursive: true, force: true });
        removeGitExcludes(excludeBlock);
    };

    try {
        for (const skill of resolved) {
            const target = join(root, skill.name);
            targets.push(target);
            let backup: string | null = null;
            if (existsSync(target)) {
                if (!backupRoot) backupRoot = mkdtempSync(join(tmpdir(), 'akoso-skill-backup-'));
                backup = join(backupRoot, `${backups.length}-${skill.name}`);
                try {
                    renameSync(target, backup);
                } catch {
                    copySkillFolder(target, backup);
                    rmSync(target, { recursive: true, force: true });
                }
            }
            backups.push({ target, backup });
            ensureDir(dirname(target));
            copySkillFolder(skill.path, target);
        }
        if (findGitRepoRoot(cwd)) excludeBlock = addGitExcludes(cwd, targets);
        const restored = { value: false };
        return {
            targetDir: root,
            skills: resolved.map((skill) => skill.name),
            restore() {
                if (restored.value) return;
                restored.value = true;
                restore();
            },
        };
    } catch (error) {
        restore();
        throw error;
    }
}

/** Temporary sync around an async run, always restored afterwards. */
export async function withAgentSkills<T>(input: SkillSyncInput, fn: () => Promise<T>): Promise<T> {
    const handle = syncSkillsForAgent(input);
    try {
        return await fn();
    } finally {
        handle?.restore();
    }
}
