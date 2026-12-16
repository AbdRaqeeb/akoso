import type { AccessService } from './access';
import type { IssueService } from './issue';
import type { RunService } from './run';

export interface Services {
    access: AccessService;
    issue: IssueService;
    run: RunService;
}
