/** Issue service: the repository plus events on the bus. */

import type { EventBus } from '../events';
import { newIssueRepository } from '../repositories/issue';
import type { IssueService, IssueStore } from '../types/issue';
import type { Repository } from '../types/repository';

export function newIssueService(repo: Repository, deps: { bus?: EventBus }): IssueService {
    const issues = repo.issue;
    const bus = deps.bus;

    function emit(event: Parameters<EventBus['emit']>[0]): void {
        void bus?.emit(event);
    }

    function create(input: Parameters<IssueService['create']>[0]) {
        const issue = issues.create(input);
        emit({ type: 'issue.created', project: issue.project, key: issue.key, title: issue.title });
        return issue;
    }

    function update(project: string, key: string, patch: Parameters<IssueService['update']>[2]) {
        const before = issues.get(project, key);
        const after = issues.update(project, key, patch);
        if (after.status !== before?.status) {
            emit({
                type: 'issue.status_changed',
                project,
                key,
                from: before?.status ?? after.status,
                to: after.status,
            });
        }
        return after;
    }

    function setStatus(project: string, key: string, status: Parameters<IssueService['setStatus']>[2]) {
        return update(project, key, { status });
    }

    function checkout(project: string, key: string, owner: string, isStale?: (owner: string | null) => boolean) {
        const before = issues.get(project, key);
        const after = issues.checkout(project, key, owner, isStale);
        if (after && before && before.status !== 'in_progress') {
            emit({ type: 'issue.status_changed', project, key, from: before.status, to: 'in_progress' });
        }
        return after;
    }

    function claimNext(
        project: string,
        owner: string,
        opts?: { assignee?: string; isStale?: (owner: string | null) => boolean }
    ) {
        const after = issues.claimNext(project, owner, opts);
        if (after) {
            emit({ type: 'issue.status_changed', project, key: after.key, from: 'todo', to: 'in_progress' });
        }
        return after;
    }

    function comment(project: string, key: string, input: Parameters<IssueService['comment']>[2]) {
        const made = issues.comment(project, key, input);
        emit({ type: 'issue.commented', project, key, author: made.author, body: made.body });
        return made;
    }

    return {
        get: issues.get,
        require: issues.require,
        list: issues.list,
        nextKey: issues.nextKey,
        openBlockers: issues.openBlockers,
        ready: issues.ready,
        delete: issues.delete,
        counts: issues.counts,
        addBlocker: issues.addBlocker,
        removeBlocker: issues.removeBlocker,
        comments: issues.comments,
        release: issues.release,
        create,
        update,
        setStatus,
        checkout,
        claimNext,
        comment,
    };
}

/** Build an issue service directly from a DB handle (used before createRepositories). */
export function newIssueServiceFromDb({ DB, bus }: IssueStore & { bus?: EventBus }): IssueService {
    return newIssueService({ issue: newIssueRepository({ DB }) } as Repository, { bus });
}
