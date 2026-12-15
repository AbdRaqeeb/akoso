import type { IssueService } from './issue';
import type { RunService } from './run';

export interface Services {
    issue: IssueService;
    run: RunService;
}
