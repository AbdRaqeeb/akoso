import type { AccessRepository } from './access';
import type { ActivityRepository } from './activity';
import type { AgentRepository } from './agent';
import type { AgentSessionRepository } from './agent-session';
import type { ApprovalRepository } from './approval';
import type { BudgetRepository } from './budget';
import type { ChatRepository } from './chat';
import type { CommentRepository } from './comment';
import type { ConfigHistoryRepository } from './config-history';
import type { CostRepository } from './cost';
import type { GoalRepository } from './goal';
import type { IssueRepository } from './issue';
import type { PortfolioRepository } from './portfolio';
import type { PreviewRepository } from './preview';
import type { RoutineRepository } from './routine';
import type { RunRepository } from './run';
import type { SearchRepository } from './search';
import type { SecretRepository } from './secret';

export interface Repository {
    access: AccessRepository;
    agents: AgentRepository;
    agentSessions: AgentSessionRepository;
    approvals: ApprovalRepository;
    budgets: BudgetRepository;
    goals: GoalRepository;
    issue: IssueRepository;
    run: RunRepository;
    cost: CostRepository;
    comment: CommentRepository;
    configHistory: ConfigHistoryRepository;
    activity: ActivityRepository;
    portfolios: PortfolioRepository;
    preview: PreviewRepository;
    routines: RoutineRepository;
    chat: ChatRepository;
    secrets: SecretRepository;
    search: SearchRepository;
}
