import type { Database } from '@akoso/db';
import type { Repository } from '../types/repository';
import { newAccessRepository } from './access';
import { newActivityRepository } from './activity';
import { newAgentRepository } from './agent';
import { newAgentSessionRepository } from './agent-session';
import { newApprovalRepository } from './approval';
import { newBudgetRepository } from './budget';
import { newChatRepository } from './chat';
import { newCommentRepository } from './comment';
import { newConfigHistoryRepository } from './config-history';
import { newCostRepository } from './cost';
import { newGoalRepository } from './goal';
import { newIssueRepository } from './issue';
import { newPortfolioRepository } from './portfolio';
import { newPreviewRepository } from './preview';
import { newRoutineRepository } from './routine';
import { newRunRepository } from './run';
import { newSearchRepository } from './search';
import { newSecretRepository } from './secret';

export { newAccessRepository } from './access';
export { newActivityRepository } from './activity';
export { newAgentRepository } from './agent';
export { newAgentSessionRepository } from './agent-session';
export { newApprovalRepository } from './approval';
export { newBudgetRepository } from './budget';
export { newChatRepository } from './chat';
export { newCommentRepository } from './comment';
export { newConfigHistoryRepository } from './config-history';
export { newCostRepository } from './cost';
export { newGoalRepository } from './goal';
export { lockIsStale, lockOwner, newIssueRepository } from './issue';
export { newMaintenanceRepository } from './maintenance';
export { newPortfolioRepository } from './portfolio';
export { newPreviewRepository } from './preview';
export { newRoutineRepository } from './routine';
export { newRunRepository } from './run';
export { buildFtsQuery, newSearchRepository } from './search';
export { newSecretRepository } from './secret';

/** Build every repository over one database handle. */
export function createRepositories(DB: Database): Repository {
    return {
        access: newAccessRepository({ DB }),
        agents: newAgentRepository({ DB }),
        agentSessions: newAgentSessionRepository({ DB }),
        approvals: newApprovalRepository({ DB }),
        budgets: newBudgetRepository({ DB }),
        goals: newGoalRepository({ DB }),
        issue: newIssueRepository({ DB }),
        run: newRunRepository({ DB }),
        cost: newCostRepository({ DB }),
        comment: newCommentRepository({ DB }),
        configHistory: newConfigHistoryRepository({ DB }),
        activity: newActivityRepository({ DB }),
        portfolios: newPortfolioRepository({ DB }),
        preview: newPreviewRepository({ DB }),
        routines: newRoutineRepository({ DB }),
        chat: newChatRepository({ DB }),
        secrets: newSecretRepository({ DB }),
        search: newSearchRepository({ DB }),
    };
}
