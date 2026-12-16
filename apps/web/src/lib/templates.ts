/** Pure helpers for the Templates page: JSON parsing, names, summaries and result wording. */

import type { ProjectTemplate, TemplateCounts, TemplateImportResult, TemplateLibrarySummary } from './types';

/** Parse a pasted or uploaded template JSON file with a clear message on bad JSON. */
export function parseTemplateText(text: string): unknown {
    const trimmed = text.trim();
    if (!trimmed) throw new Error('Paste a template JSON or choose a .json file first.');
    try {
        const parsed: unknown = JSON.parse(trimmed);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('The template must be a JSON object.');
        }
        return parsed;
    } catch (error) {
        if (error instanceof Error && error.message.startsWith('The template')) throw error;
        throw new Error(`That file is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
}

export function templateFileName(project: string): string {
    const safe = project.trim().replace(/[^A-Za-z0-9._-]+/g, '-') || 'project';
    return `${safe}-template.json`;
}

export function templateCountsText(counts: TemplateCounts): string {
    const parts = [
        `${counts.agents} agent${counts.agents === 1 ? '' : 's'}`,
        `${counts.skills} skill${counts.skills === 1 ? '' : 's'}`,
        `${counts.routines} routine${counts.routines === 1 ? '' : 's'}`,
        `${counts.budgets} budget${counts.budgets === 1 ? '' : 's'}`,
        `${counts.policy} policy label${counts.policy === 1 ? '' : 's'}`,
    ];
    return parts.join(' · ');
}

export function templateCardMeta(summary: TemplateLibrarySummary): string {
    const bits = [templateCountsText(summary.counts)];
    if (summary.project) bits.push(`from ${summary.project}`);
    return bits.join(' · ');
}

export function summarizeTemplateImport(result: TemplateImportResult): string {
    const { agents, skills, routines, budgets, policy } = result.counts;
    const parts: string[] = [];
    if (agents) parts.push(`${agents} agent${agents === 1 ? '' : 's'}`);
    if (skills) parts.push(`${skills} skill${skills === 1 ? '' : 's'}`);
    if (routines) parts.push(`${routines} routine${routines === 1 ? '' : 's'}`);
    if (budgets) parts.push(`${budgets} budget${budgets === 1 ? '' : 's'}`);
    if (policy) parts.push(`${policy} policy label${policy === 1 ? '' : 's'}`);
    const what = parts.length ? parts.join(', ') : 'nothing (empty template)';
    return `Imported ${what} into ${result.project}`;
}

/** Shape check for the export preview/download (the server already validates). */
export function templateJson(template: ProjectTemplate): string {
    return `${JSON.stringify(template, null, 2)}\n`;
}
