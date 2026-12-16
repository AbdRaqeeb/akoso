import { describe, expect, test } from 'bun:test';
import {
    parseTemplateText,
    summarizeTemplateImport,
    templateCardMeta,
    templateCountsText,
    templateFileName,
    templateJson,
} from '../src/lib/templates';
import type { ProjectTemplate, TemplateImportResult, TemplateLibrarySummary } from '../src/lib/types';

const template: ProjectTemplate = {
    version: 1,
    project: 'alpha',
    agents: [],
    skills: [],
    routines: [],
    policy: {},
    budgets: [],
};

describe('web template helpers', () => {
    test('parses pasted JSON with clear errors', () => {
        expect(parseTemplateText(' { "version": 1 } ')).toEqual({ version: 1 });
        expect(() => parseTemplateText('')).toThrow(/Paste a template JSON/);
        expect(() => parseTemplateText('[1, 2]')).toThrow(/must be a JSON object/);
        expect(() => parseTemplateText('{ nope')).toThrow(/not valid JSON/);
    });

    test('formats counts, library card metadata and safe file names', () => {
        const counts = { agents: 2, skills: 1, routines: 0, budgets: 1, policy: 3 };
        expect(templateCountsText(counts)).toBe('2 agents · 1 skill · 0 routines · 1 budget · 3 policy labels');
        const summary: TemplateLibrarySummary = {
            name: 'starter',
            version: 1,
            exportedAt: null,
            project: 'alpha',
            counts,
        };
        expect(templateCardMeta(summary)).toContain('from alpha');
        expect(templateFileName('my project/one')).toBe('my-project-one-template.json');
        expect(templateFileName('')).toBe('project-template.json');
        expect(templateJson(template)).toContain('"version": 1');
    });

    test('summarizes import results for toasts', () => {
        const result: TemplateImportResult = {
            project: 'beta',
            agents: ['builder'],
            skills: ['review'],
            routines: { created: ['daily'], updated: [] },
            budgets: [],
            policy: {},
            counts: { agents: 1, skills: 1, routines: 1, budgets: 0, policy: 0 },
        };
        expect(summarizeTemplateImport(result)).toBe('Imported 1 agent, 1 skill, 1 routine into beta');
        expect(
            summarizeTemplateImport({ ...result, counts: { agents: 0, skills: 0, routines: 0, budgets: 0, policy: 0 } })
        ).toBe('Imported nothing (empty template) into beta');
    });
});
