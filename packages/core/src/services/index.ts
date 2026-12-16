import { newRegistry } from '../registry';
import type { EventBus } from '../types/events';
import type { Registry } from '../types/registry';
import type { Repository } from '../types/repository';
import type { Services } from '../types/service';
import { newAccessService } from './access';
import { newAgentService } from './agent';
import { newAgentSessionService } from './agent-session';
import { newApprovalService } from './approval';
import { newBudgetService } from './budget';
import { newConfigHistoryService } from './config-history';
import { newCostService } from './cost';
import { newGoalService } from './goal';
import { newIssueService } from './issue';
import { newOrgService } from './org';
import { newPlanService } from './plan';
import { newPortfolioService } from './portfolio';
import { newRoutineService } from './routine';
import { newRunService } from './run';
import { newSearchService } from './search';
import { newSecretService } from './secret';
import { newSessionService } from './sessions';
import { newSkillsService } from './skills';

export * from './access';
export * from './agent';
export * from './agent-session';
export * from './agent-tools';
export * from './approval';
export * from './budget';
export * from './chat';
export * from './config-history';
export * from './conflict';
export * from './cost';
export * from './diagnosis';
export * from './goal';
export * from './heartbeat';
export * from './issue';
export * from './maintenance';
export * from './mcp';
export * from './org';
export * from './pipeline';
export * from './plan';
export * from './portfolio';
export * from './preview';
export * from './push-state';
export * from './questions';
export * from './routine';
export * from './run';
export * from './scheduler';
export * from './search';
export * from './secret';
export * from './sessions';
export * from './skills';
export * from './supervisor';
export * from './sync';
export * from './telemetry';
export * from './template';

export interface ServiceDependencies {
    bus?: EventBus;
    registry?: Registry;
    /** Database handle, needed for services that run agent sessions (plan). */
    db?: import('@akoso/db').Database;
    /** Root for plan run artifacts; defaults to `<data>/runs`. */
    runsRoot?: string;
    /** Registered projects for matching external sessions by cwd. */
    projects?: () => { name: string; path: string }[];
    /** Diagnose visible projects for portfolio overview problems. */
    problems?: (projects: string[]) => import('../types/diagnosis').Problem[];
}

/** Build every service over the repositories plus shared dependencies. */
export function createServices(repo: Repository, deps: ServiceDependencies): Services {
    const access = newAccessService(repo);
    const goals = newGoalService(repo);
    const budget = newBudgetService({
        budgets: repo.budgets,
        cost: repo.cost,
        portfolios: repo.portfolios,
        approvals: repo.approvals,
        activity: repo.activity,
        bus: deps.bus,
    });
    return {
        access,
        agents: newAgentService({
            agents: repo.agents,
            issues: repo.issue,
            runs: repo.run,
            activity: repo.activity,
            bus: deps.bus,
            db: deps.db,
        }),
        agentSessions: newAgentSessionService({ agentSessions: repo.agentSessions }),
        approvals: newApprovalService({ approvals: repo.approvals, bus: deps.bus }),
        budget,
        cost: newCostService(repo),
        configHistory: newConfigHistoryService({
            db: deps.db as import('@akoso/db').Database,
            history: repo.configHistory,
            agents: repo.agents,
            activity: repo.activity,
        }),
        goals,
        issue: newIssueService(repo, deps),
        org: newOrgService({
            access,
            agents: repo.agents,
            issues: repo.issue,
            runs: repo.run,
            portfolios: repo.portfolios,
        }),
        plan: newPlanService({
            db: deps.db as import('@akoso/db').Database,
            repo,
            registry: deps.registry ?? newRegistry(),
            bus: deps.bus,
            runsRoot: deps.runsRoot,
        }),
        portfolios: newPortfolioService({
            portfolios: repo.portfolios,
            access,
            goals,
            issues: repo.issue,
            agents: repo.agents,
            runs: repo.run,
            activity: repo.activity,
            cost: repo.cost,
            budget,
            problems: deps.problems,
        }),
        routines: newRoutineService({
            routines: repo.routines,
            issue: repo.issue,
            activity: repo.activity,
            bus: deps.bus,
        }),
        run: newRunService(repo),
        secrets: newSecretService({ secrets: repo.secrets }),
        search: newSearchService(repo.search),
        sessions: newSessionService({
            registry: deps.registry ?? newRegistry(),
            projects: deps.projects ?? (() => []),
            visibleProjects: (user) => access.visibleProjects(user),
        }),
        skills: newSkillsService(),
    };
}
