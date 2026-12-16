/** Portable project templates (T35): agents, repo skills, routines, policy and budgets — never secrets. */

import type { ConfigHistorySink, McpConfig } from '@akoso/config';
import type { Database } from '@akoso/db';
import type { WakeTrigger } from './agent';
import type { RoutineIssueTemplate } from './routine';

export const TEMPLATE_VERSION = 1;

/** One named agent file in portable form (frontmatter fields plus instructions). */
export interface TemplateAgent {
    name: string;
    role: string;
    runner: string;
    model: string;
    skills: string[];
    manager: string | null;
    timeout_min: number;
    /** Whole minutes between heartbeats; 0 means off. */
    heartbeat: number;
    wake_on: WakeTrigger[];
    /** Per-agent MCP servers (never resolved secrets, only `${secret:NAME}` references). */
    mcp?: McpConfig;
    instructions: string;
}

export interface TemplateSkill {
    name: string;
    /** Relative POSIX paths (e.g. `SKILL.md`, `references/checklist.md`) mapped to UTF-8 text. */
    files: Record<string, string>;
}

export interface TemplateRoutine {
    name: string;
    cron: string;
    issueTemplate: RoutineIssueTemplate;
    assignee: string | null;
    enabled: boolean;
}

export interface TemplateBudget {
    /** Templates carry project and agent budgets only; portfolio budgets stay instance-specific. */
    scope: 'project' | 'agent';
    target: string;
    monthlyCapUsd: number;
    enabled: boolean;
}

export interface ProjectTemplate {
    version: typeof TEMPLATE_VERSION;
    exportedAt?: string;
    /** Source project name; metadata only (targets are remapped on import). */
    project?: string;
    agents: TemplateAgent[];
    skills: TemplateSkill[];
    routines: TemplateRoutine[];
    policy: Record<string, string[]>;
    budgets: TemplateBudget[];
}

export interface TemplateCounts {
    agents: number;
    skills: number;
    routines: number;
    budgets: number;
    policy: number;
}

export interface TemplateLibrarySummary {
    name: string;
    version: number;
    exportedAt: string | null;
    project: string | null;
    counts: TemplateCounts;
}

export interface TemplateImportResult {
    project: string;
    agents: string[];
    skills: string[];
    routines: { created: string[]; updated: string[] };
    budgets: TemplateBudget[];
    policy: Record<string, string[]>;
    counts: {
        agents: number;
        skills: number;
        routines: number;
        budgets: number;
        policy: number;
    };
}

export interface TemplateProject {
    name: string;
    path: string;
}

export interface ExportTemplateInput {
    db: Database;
    project: TemplateProject;
}

export interface ImportTemplateInput {
    db: Database;
    project: TemplateProject;
    template: unknown;
    history?: ConfigHistorySink;
    actor?: string | null;
    action?: string;
    message?: string;
}
