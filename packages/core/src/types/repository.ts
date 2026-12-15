import type { IssueRepository } from './issue';
import type { RunRepository } from './run';

export interface Repository {
    issue: IssueRepository;
    run: RunRepository;
}
