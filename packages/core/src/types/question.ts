import type { Database } from '@akoso/db';
import type { Comment } from './comment';
import type { EventBus } from './events';
import type { IssueService } from './issue';
import type { Run } from './run';

/** A human reply found after a run asked its question. */
export interface PendingQuestionAnswer {
    text: string;
    comment?: Comment;
}

export interface ClaimWaitingAnswerInput {
    db: Database;
    run: Run;
    issueService: IssueService;
    bus?: EventBus;
    actor?: string;
}
