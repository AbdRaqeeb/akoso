/** Approval service: creates and decides approval rows and emits bus events. */

import type { ApprovalRepository, ApprovalService } from '../types/approval';
import type { EventBus } from '../types/events';

export interface ApprovalServiceInput {
    approvals: ApprovalRepository;
    bus?: EventBus;
}

export function newApprovalService(input: ApprovalServiceInput): ApprovalService {
    const repo = input.approvals;

    function create(row: Parameters<ApprovalService['create']>[0]) {
        const made = repo.create(row);
        void input.bus?.emit({
            type: 'approval.requested',
            id: made.id,
            ...(made.project ? { project: made.project } : {}),
            kind: made.kind,
            subject: made.subject,
        });
        return made;
    }

    function decide(id: number, decision: Parameters<ApprovalService['decide']>[1]) {
        const decided = repo.decide(id, decision);
        void input.bus?.emit({ type: 'approval.decided', id: decided.id, status: decided.status });
        return decided;
    }

    return {
        create,
        get: repo.get,
        require: repo.require,
        list: repo.list,
        decide,
    };
}
