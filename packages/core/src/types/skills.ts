/** Skills manager (T31): SKILL.md folders from the shared library and per-repo `.akoso/skills/`. */

import type { RunnerAdapter } from '@akoso/adapter-sdk';

export const SKILL_FILE = 'SKILL.md';
export const REPO_SKILLS_DIR = '.akoso/skills';

export type SkillSource = 'shared' | 'repo';

export interface Skill {
    /** Canonical name: frontmatter `name`, falling back to the folder name. */
    name: string;
    description: string;
    /** Absolute path of the skill folder (the directory containing SKILL.md). */
    path: string;
    source: SkillSource;
    /** Project name for repo skills; absent for shared-library skills. */
    project?: string;
    /** All top-level frontmatter keys, kept verbatim as strings. */
    frontmatter?: Record<string, string>;
    /** Shared skills shadowed by a repo skill of the same name in the listed projects. */
    overriddenBy?: string[];
    /** `project/agent` entries using this skill (filled by the server API). */
    usedBy?: string[];
}

export interface ParsedSkill {
    name: string;
    description: string;
    frontmatter: Record<string, string>;
    body: string;
}

export interface ProjectSkillsRef {
    name: string;
    path: string;
}

export interface ListSkillsInput {
    /** Restrict repo skills to these projects (and mark shared overrides). */
    projects?: ProjectSkillsRef[];
}

export interface AddSkillInput {
    /** Local folder/SKILL.md path or a git URL (https, ssh, git, file). */
    source: string;
    /** Install under this name instead of the skill's own name. */
    name?: string;
    /** Replace an existing shared skill with the same name. */
    force?: boolean;
}

export interface RemoveSkillInput {
    name: string;
}

export interface SkillSyncTarget {
    name?: string;
    skills?: string[];
}

export interface SkillSyncInput {
    /** Where the agent runs: a task worktree, or the main checkout for plan/heartbeat/chat. */
    cwd: string;
    /** The agent whose skills[] should be available. */
    agent: SkillSyncTarget;
    /** Main checkout path holding `.akoso/skills`; defaults to `cwd`. */
    projectPath?: string;
    /** Runner adapter (or a plain object with the same skillsDir field). */
    runner: Pick<RunnerAdapter, 'skillsDir'> & { id?: string };
}

export interface SkillSyncHandle {
    /** Directory where skills were placed, e.g. `<cwd>/.claude/skills`. */
    targetDir: string;
    /** Skill names synced for this run. */
    skills: string[];
    /** Restore pre-existing paths and remove everything synced for this run. */
    restore(): void;
}

export interface SkillsServiceInput {
    /** Override the shared library root (tests); defaults to `<config>/skills`. */
    sharedDir?: string;
}

export interface SkillsService {
    sharedDir(): string;
    list(input?: ListSkillsInput): Skill[];
    resolve(name: string, projectPath?: string): Skill | undefined;
    add(input: AddSkillInput): Skill;
    remove(name: string): Skill;
}
