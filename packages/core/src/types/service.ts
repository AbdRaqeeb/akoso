import type { AccessService } from './access';
import type { IssueService } from './issue';
import type { RunService } from './run';
import type { SessionService } from './session';

export interface Services {
    access: AccessService;
    issue: IssueService;
    run: RunService;
    sessions: SessionService;
}
