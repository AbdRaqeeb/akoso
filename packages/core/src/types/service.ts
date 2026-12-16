import type { AccessService } from './access';
import type { AgentService } from './agent';
import type { AgentSessionService } from './agent-session';
import type { ApprovalService } from './approval';
import type { BudgetService } from './budget';
import type { ConfigHistoryService } from './config-history';
import type { CostService } from './cost';
import type { GoalService } from './goal';
import type { IssueService } from './issue';
import type { PlanService } from './plan';
import type { PortfolioService } from './portfolio';
import type { RoutineService } from './routine';
import type { RunService } from './run';
import type { SecretService } from './secret';
import type { SessionService } from './session';
import type { SkillsService } from './skills';

export interface Services {
    access: AccessService;
    agents: AgentService;
    agentSessions: AgentSessionService;
    approvals: ApprovalService;
    budget: BudgetService;
    cost: CostService;
    configHistory: ConfigHistoryService;
    goals: GoalService;
    issue: IssueService;
    plan: PlanService;
    portfolios: PortfolioService;
    routines: RoutineService;
    run: RunService;
    secrets: SecretService;
    sessions: SessionService;
    skills: SkillsService;
}
