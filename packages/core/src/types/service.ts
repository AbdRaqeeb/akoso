import type { AccessService } from './access';
import type { AgentService } from './agent';
import type { CostService } from './cost';
import type { GoalService } from './goal';
import type { IssueService } from './issue';
import type { RunService } from './run';
import type { SessionService } from './session';

export interface Services {
    access: AccessService;
    agents: AgentService;
    cost: CostService;
    goals: GoalService;
    issue: IssueService;
    run: RunService;
    sessions: SessionService;
}
