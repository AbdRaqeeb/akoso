import { describe, expect, test } from 'bun:test';
import {
    approvalKindLabel,
    approvalRequester,
    approvalStatusLabel,
    approvalSummary,
    canDecideApproval,
} from '../src/lib/approvals';
import type { Approval } from '../src/lib/types';

const base: Approval = {
    id: 1,
    project: 'alpha',
    kind: 'plan',
    status: 'pending',
    subject: 'goal:3',
    payload: { summary: 'Ship auth', issueKeys: ['T-1', 'T-2'] },
    requestedBy: 'alice',
    requesterAgent: 'lead',
    decidedBy: null,
    note: null,
    createdAt: '2026-12-16T10:00:00Z',
    decidedAt: null,
};

describe('web approvals helpers', () => {
    test('labels kinds and statuses', () => {
        expect(approvalKindLabel('plan')).toBe('Plan');
        expect(approvalKindLabel('agent')).toBe('Agent');
        expect(approvalKindLabel('merge')).toBe('Merge');
        expect(approvalKindLabel('budget')).toBe('Budget');
        expect(approvalKindLabel('custom')).toBe('custom');
        expect(approvalStatusLabel('pending')).toBe('Pending');
        expect(approvalStatusLabel('revision')).toBe('Revision requested');
    });

    test('summaries cover plan, agent, merge and budget payloads', () => {
        expect(approvalSummary(base)).toBe('Ship auth · 2 draft issues');
        expect(
            approvalSummary({
                ...base,
                kind: 'agent',
                subject: 'agent:security-reviewer',
                payload: { name: 'security-reviewer', role: 'verifier', runner: 'mock', model: 'sec' },
            })
        ).toBe('Create agent security-reviewer · verifier · mock:sec');
        expect(
            approvalSummary({
                ...base,
                kind: 'merge',
                subject: 'issue:T-4',
                payload: { issueKey: 'T-4', title: 'Login form' },
            })
        ).toBe('Merge T-4: Login form');
        expect(
            approvalSummary({
                ...base,
                kind: 'budget',
                subject: 'budget:project:alpha',
                payload: { budgetScope: 'project', budgetTarget: 'alpha', period: '2026-12' },
            })
        ).toBe('Override project budget for alpha (2026-12)');
    });

    test('requester fallback and decide permission', () => {
        expect(approvalRequester(base)).toBe('lead');
        expect(approvalRequester({ ...base, requesterAgent: null, requestedBy: 'alice', payload: {} })).toBe('alice');
        expect(
            approvalRequester({ ...base, requesterAgent: null, requestedBy: null, payload: { agent: 'builder' } })
        ).toBe('builder');

        expect(
            canDecideApproval({ project: 'alpha' }, { canProject: (action) => action === 'approve', isAdmin: false })
        ).toBe(true);
        expect(canDecideApproval({ project: 'alpha' }, { canProject: () => false, isAdmin: false })).toBe(false);
        expect(canDecideApproval({ project: null }, { canProject: () => true, isAdmin: false })).toBe(false);
        expect(canDecideApproval({ project: null }, { canProject: () => false, isAdmin: true })).toBe(true);
    });
});
