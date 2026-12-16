import { describe, expect, test } from 'bun:test';
import { canProject } from '../src/lib/permissions';
import {
    canAnswerQuestion,
    canUseProblemAction,
    conflictResolverPath,
    problemActionPermission,
    problemKindLabel,
    problemTaskLabel,
    problemTone,
    questionAnswerUsesComment,
    visibleProblemActions,
} from '../src/lib/problems';
import type { ProblemAction } from '../src/lib/types';

describe('web problem action mapping', () => {
    test('read-only viewers only see open; members can run and unblock', () => {
        const actions: ProblemAction[] = [
            'resolve',
            'agent-fix',
            'answer',
            'retry-merge',
            'mark-merged',
            'merge',
            'resume',
            'reverify',
            'unblock',
            'run-fresh',
            'clean',
            'stash',
            'commit-base',
            'push',
            'stop',
            'open',
        ];
        const viewer = visibleProblemActions({ actions }, (a) => canProject('viewer', a));
        expect(viewer).toEqual(['open']);
        const member = visibleProblemActions({ actions }, (a) => canProject('member', a));
        expect(member).toEqual(actions);
        const owner = visibleProblemActions({ actions }, (a) => canProject('owner', a));
        expect(owner).toEqual(actions);
        expect(canUseProblemAction((a) => canProject('viewer', a), 'stash')).toBe(false);
        expect(problemActionPermission('unblock')).toBe('edit_issue');
        expect(problemActionPermission('open')).toBeNull();
    });

    test('labels, tones and prepared routes are stable', () => {
        expect(problemKindLabel('checks-failed')).toBe('Checks failing');
        expect(problemKindLabel('question')).toBe('Question');
        expect(problemTone('merge-conflict')).toBe('merge');
        expect(problemTone('missing-cli')).toBe('bad');
        expect(problemTone('question')).toBe('wait');
        expect(problemTaskLabel({ task: '', kind: 'dirty-base' })).toBe('main checkout');
        expect(conflictResolverPath({ project: 'alpha', task: 'T-1' })).toBe('/projects/alpha/issues/T-1/conflicts');
    });

    test('question answer boxes use the comment endpoint and require comment permission', () => {
        expect(questionAnswerUsesComment({ kind: 'question' })).toBe(true);
        expect(questionAnswerUsesComment({ kind: 'checks-failed' })).toBe(false);
        expect(canAnswerQuestion((action) => canProject('viewer', action))).toBe(false);
        expect(canAnswerQuestion((action) => canProject('member', action))).toBe(true);
        expect(canAnswerQuestion((action) => canProject('owner', action))).toBe(true);
    });
});
