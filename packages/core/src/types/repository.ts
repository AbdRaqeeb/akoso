import type { ActivityRepository } from './activity';
import type { CommentRepository } from './comment';
import type { CostRepository } from './cost';
import type { IssueRepository } from './issue';
import type { RunRepository } from './run';

export interface Repository {
    issue: IssueRepository;
    run: RunRepository;
    cost: CostRepository;
    comment: CommentRepository;
    activity: ActivityRepository;
}
