import { describe, expect, test } from 'bun:test';
import { needsYouCounts, needsYouHeadline, problemQuestionText, questionAnswerTarget } from '../src/lib/needs-you';
import type { Problem } from '../src/lib/types';

const problem = (kind: Problem['kind'], overrides: Partial<Problem> = {}): Problem => ({
    id: `alpha:${kind}`,
    project: 'alpha',
    task: 'T-1',
    kind,
    headline: `${kind} headline`,
    summary: 'summary',
    next: 'next',
    actions: ['open'],
    primary: 'open',
    excerpt: '',
    hasRun: true,
    ...overrides,
});

describe('needs you counts and question helpers', () => {
    test('counts problems (including questions) and pending approvals without double counting', () => {
        const questions = [problem('question', { question: 'Which DB?' })];
        const problems = [problem('checks-failed'), ...questions, problem('merge-conflict')];
        const counts = needsYouCounts(problems, [{ id: 1 }, { id: 2 }]);
        expect(counts).toEqual({ problems: 3, questions: 1, approvals: 2, total: 5 });
        expect(needsYouCounts(undefined, undefined)).toEqual({ problems: 0, questions: 0, approvals: 0, total: 0 });
        expect(needsYouCounts([], [{ id: 1 }])).toEqual({ problems: 0, questions: 0, approvals: 1, total: 1 });
    });

    test('headline is All clear only when nothing at all is waiting', () => {
        expect(needsYouHeadline(0)).toBe('All clear');
        expect(needsYouHeadline(1)).toBe('1 thing needs you');
        expect(needsYouHeadline(2)).toBe('2 things need you');
    });

    test('question text and answer target point at the issue comments endpoint', () => {
        const waiting = problem('question', { question: '  Which database?  ', excerpt: 'fallback' });
        expect(problemQuestionText(waiting)).toBe('Which database?');
        expect(problemQuestionText(problem('question', { excerpt: 'fallback' }))).toBe('fallback');
        expect(questionAnswerTarget(waiting)).toEqual({ project: 'alpha', task: 'T-1' });
        expect(questionAnswerTarget(problem('question', { task: '' }))).toBeNull();
        expect(questionAnswerTarget(problem('checks-failed'))).toBeNull();
    });
});
