import type { AccessRepository } from './access';
import type { ActivityRepository } from './activity';
import type { ChatRepository } from './chat';
import type { CommentRepository } from './comment';
import type { CostRepository } from './cost';
import type { IssueRepository } from './issue';
import type { PreviewRepository } from './preview';
import type { RunRepository } from './run';

export interface Repository {
    access: AccessRepository;
    issue: IssueRepository;
    run: RunRepository;
    cost: CostRepository;
    comment: CommentRepository;
    activity: ActivityRepository;
    preview: PreviewRepository;
    chat: ChatRepository;
}
