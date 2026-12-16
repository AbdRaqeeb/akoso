/** Issue service: the repository plus comments, source state and events on the bus. */

import { appError } from '@akoso/shared';
import { newCommentRepository } from '../repositories/comment';
import { newIssueRepository } from '../repositories/issue';
import type { Comment } from '../types/comment';
import type { EventBus } from '../types/events';
import type { IssueService, IssueStore } from '../types/issue';
import type { Repository } from '../types/repository';

export function newIssueService(repo: Repository, deps: { bus?: EventBus } = {}): IssueService {
    const issues = repo.issue;
    const commentsRepo = repo.comment;
    const bus = deps.bus;

    function emit(event: Parameters<EventBus['emit']>[0]): void {
        void bus?.emit(event);
    }

    function create(input: Parameters<IssueService['create']>[0], actor?: string) {
        const issue = issues.create(input, actor);
        emit({ type: 'issue.created', project: issue.project, key: issue.key, title: issue.title });
        return issue;
    }

    function update(project: string, key: string, patch: Parameters<IssueService['update']>[2], actor?: string) {
        const before = issues.get(project, key);
        const after = issues.update(project, key, patch, actor);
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

    function setStatus(project: string, key: string, status: Parameters<IssueService['setStatus']>[2], actor?: string) {
        return update(project, key, { status }, actor);
    }

    function checkout(
        project: string,
        key: string,
        owner: string,
        isStale?: (owner: string | null) => boolean,
        actor?: string
    ) {
        const before = issues.get(project, key);
        const after = issues.checkout(project, key, owner, isStale, actor);
        if (after && before && before.status !== 'in_progress') {
            emit({ type: 'issue.status_changed', project, key, from: before.status, to: 'in_progress' });
        }
        return after;
    }

    function claimNext(
        project: string,
        owner: string,
        opts?: { assignee?: string; isStale?: (owner: string | null) => boolean },
        actor?: string
    ) {
        const after = issues.claimNext(project, owner, opts, actor);
        if (after) {
            emit({ type: 'issue.status_changed', project, key: after.key, from: 'todo', to: 'in_progress' });
        }
        return after;
    }

    function comment(project: string, key: string, input: Parameters<IssueService['comment']>[2]): Comment {
        const body = input.body.trim();
        if (!body) throw appError('issue/invalid', 'a comment needs text');
        const issue = issues.require(project, key);
        const made = commentsRepo.create(issue.id, { ...input, body });
        emit({ type: 'issue.commented', project, key, author: made.author, body: made.body });
        return made;
    }

    function comments(project: string, key: string): Comment[] {
        return commentsRepo.listByIssue(issues.require(project, key).id);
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
        sourceStates: issues.sourceStates,
        setSourceState: issues.setSourceState,
        release: issues.release,
        create,
        update,
        setStatus,
        checkout,
        claimNext,
        comment,
        comments,
    };
}

/** Build an issue service directly from a DB handle (used before createRepositories). */
export function newIssueServiceFromDb({ DB, bus }: IssueStore & { bus?: EventBus }): IssueService {
    return newIssueService(
        {
            issue: newIssueRepository({ DB }),
            comment: newCommentRepository({ DB }),
        } as Repository,
        { bus }
    );
}
