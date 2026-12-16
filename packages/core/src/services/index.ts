import { newRegistry } from '../registry';
import type { EventBus } from '../types/events';
import type { Registry } from '../types/registry';
import type { Repository } from '../types/repository';
import type { Services } from '../types/service';
import { newAccessService } from './access';
import { newAgentService } from './agent';
import { newCostService } from './cost';
import { newGoalService } from './goal';
import { newIssueService } from './issue';
import { newRunService } from './run';
import { newSessionService } from './sessions';

export * from './access';
export * from './agent';
export * from './agent-tools';
export * from './chat';
export * from './conflict';
export * from './cost';
export * from './diagnosis';
export * from './goal';
export * from './issue';
export * from './maintenance';
export * from './pipeline';
export * from './preview';
export * from './push-state';
export * from './questions';
export * from './run';
export * from './scheduler';
export * from './sessions';
export * from './supervisor';
export * from './sync';

export interface ServiceDependencies {
    bus?: EventBus;
    registry?: Registry;
    /** Registered projects for matching external sessions by cwd. */
    projects?: () => { name: string; path: string }[];
}

/** Build every service over the repositories plus shared dependencies. */
export function createServices(repo: Repository, deps: ServiceDependencies): Services {
    const access = newAccessService(repo);
    return {
        access,
        agents: newAgentService({ agents: repo.agents }),
        cost: newCostService(repo),
        goals: newGoalService(repo),
        issue: newIssueService(repo, deps),
        run: newRunService(repo),
        sessions: newSessionService({
            registry: deps.registry ?? newRegistry(),
            projects: deps.projects ?? (() => []),
            visibleProjects: (user) => access.visibleProjects(user),
        }),
    };
}
