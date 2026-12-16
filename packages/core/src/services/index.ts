import type { EventBus } from '../types/events';
import type { Repository } from '../types/repository';
import type { Services } from '../types/service';
import { newAccessService } from './access';
import { newIssueService } from './issue';
import { newRunService } from './run';

export * from './access';
export * from './chat';
export * from './conflict';
export * from './diagnosis';
export * from './issue';
export * from './pipeline';
export * from './preview';
export * from './push-state';
export * from './run';
export * from './scheduler';
export * from './supervisor';
export * from './sync';

/** Build every service over the repositories plus shared dependencies. */
export function createServices(repo: Repository, deps: { bus?: EventBus }): Services {
    return {
        access: newAccessService(repo),
        issue: newIssueService(repo, deps),
        run: newRunService(repo),
    };
}
