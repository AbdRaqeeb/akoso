import type { AccessService } from './access';
import type { AgentService } from './agent';
import type { ApprovalService } from './approval';
import type { CostService } from './cost';
import type { GoalService } from './goal';
import type { IssueService } from './issue';
import type { PlanService } from './plan';
import type { RunService } from './run';
import type { SessionService } from './session';

export interface Services {
    access: AccessService;
    agents: AgentService;
    approvals: ApprovalService;
    cost: CostService;
    goals: GoalService;
    issue: IssueService;
    plan: PlanService;
    run: RunService;
    sessions: SessionService;
}
