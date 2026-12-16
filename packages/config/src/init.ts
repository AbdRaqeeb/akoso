/** `akoso init`: detect, write `.akoso/`, tidy the repo, register it. */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Database } from '@akoso/db';
import { appendOnce, expand, runSync } from '@akoso/shared';
import { writeDefaultAgentFiles } from './agents';
import { defaultProject } from './defaults';
import { detectCommands, detectPreview, detectTasks, findEnvFiles } from './detect';
import type { ConfigWriteOptions } from './history';
import { deepMerge } from './merge';
import { currentBranch, loadProject, readRawConfig, saveProject } from './project';
import { assertGitRepo, type ProjectRow, registerProject } from './registry';
import type { ProjectConfig, ResolvedProject } from './types';

export const ENV_TEMPLATE = (name: string) => `#!/usr/bin/env bash
# Sourced before setup, checks and every agent session for this project.
# Akoso provides: AKOSO_PROJECT, AKOSO_TASK, AKOSO_RUN_ID,
# AKOSO_WORKTREE, AKOSO_RUN_DIR.
# Use it to give each run its own database, Redis index and ports.
#
# example:
# export DATABASE_URL="postgres://postgres:postgres@localhost:5432/${name}_\${AKOSO_RUN_ID}"
# export WEB_PORT=3100
`;

export const GITIGNORE_BLOCK = `# akoso run artifacts
.akoso/runs/
.akoso/*.log
.akoso/*.lock
`;

export const GITATTRIBUTES = `# Keep text files LF in the repository and in the working tree.
* text=auto eol=lf

*.sh text eol=lf
*.bat text eol=crlf
*.cmd text eol=crlf

*.png binary
*.jpg binary
*.jpeg binary
*.gif binary
*.webp binary
*.ico binary
*.woff binary
*.woff2 binary
*.ttf binary
*.pdf binary
*.zip binary
`;

export const EDITORCONFIG = `root = true

[*]
charset = utf-8
end_of_line = lf
insert_final_newline = true
trim_trailing_whitespace = true
indent_style = space
indent_size = 4

[*.{md,mdx}]
trim_trailing_whitespace = false
`;

const read = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : '');

/** LF line endings as the repo rule, so agents and people never fight over them. */
export function ensureRepoHygiene(repo: string): string[] {
    const notes: string[] = [];
    const attributes = join(repo, '.gitattributes');
    if (!existsSync(attributes)) {
        writeFileSync(attributes, GITATTRIBUTES);
        notes.push('.gitattributes created (text=auto eol=lf)');
    } else if (!read(attributes).includes('eol=lf')) {
        notes.push('warning: .gitattributes has no `eol=lf` rule; add `* text=auto eol=lf`');
    }
    const editor = join(repo, '.editorconfig');
    if (!existsSync(editor)) {
        writeFileSync(editor, EDITORCONFIG);
        notes.push('.editorconfig created (end_of_line = lf)');
    } else if (!read(editor).includes('end_of_line')) {
        notes.push('warning: .editorconfig has no `end_of_line = lf`');
    }
    runSync(['git', '-C', repo, 'config', 'core.autocrlf', 'false']);
    return notes;
}

export interface InitResult {
    project: ProjectRow;
    config: ResolvedProject;
    created: boolean;
    importedFromAroom: boolean;
    notes: string[];
}

export function initProject(db: Database, path: string, name?: string, options?: ConfigWriteOptions): InitResult {
    const repo = expand(path);
    assertGitRepo(repo);
    const existing = readRawConfig(repo);
    let created = false;
    let writeOptions: ConfigWriteOptions | undefined = options
        ? { ...options, project: options.project ?? (name || basename(repo)) }
        : undefined;
    if (!existing.exists) {
        const cfg: ProjectConfig = defaultProject();
        cfg.project = name || basename(repo);
        cfg.base_branch = currentBranch(repo) || 'main';
        cfg.tasks = detectTasks(repo);
        cfg.commands = { ...cfg.commands, ...detectCommands(repo) };
        cfg.preview = detectPreview(repo);
        cfg.isolation.copy_env = findEnvFiles(repo);
        if (options) writeOptions = { ...options, project: options.project ?? cfg.project };
        saveProject(repo, cfg, writeOptions);
        created = true;
    } else if (existing.legacy) {
        // Import aroom's config as the new file; aroom's own file is left untouched.
        const cfg = deepMerge(defaultProject(), existing.raw) as ProjectConfig;
        if (name) cfg.project = name;
        if (options) writeOptions = { ...options, project: options.project ?? cfg.project };
        saveProject(repo, cfg, writeOptions);
    } else if (name) {
        const cfg = { ...deepMerge(defaultProject(), existing.raw), project: name };
        if (options) writeOptions = { ...options, project: options.project ?? cfg.project };
        saveProject(repo, cfg, writeOptions);
    }

    const config = loadProject(repo);
    if (options) writeOptions = { ...options, project: options.project ?? config.project };
    const envPath = join(repo, config.isolation.env_script);
    if (config.isolation.env_script && !existsSync(envPath)) {
        mkdirSync(dirname(envPath), { recursive: true });
        writeFileSync(envPath, ENV_TEMPLATE(config.project));
        if (process.platform !== 'win32') chmodSync(envPath, 0o755);
    }
    appendOnce(join(repo, '.gitignore'), GITIGNORE_BLOCK);
    const notes = ensureRepoHygiene(repo);
    const wroteAgents = writeDefaultAgentFiles(repo, config.agents, writeOptions);
    if (wroteAgents.length) notes.push(`default agents written: ${wroteAgents.join(', ')}`);
    const project = registerProject(db, repo, config.project);
    return { project, config, created, importedFromAroom: existing.legacy, notes };
}
