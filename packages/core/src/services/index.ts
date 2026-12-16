import type { EventBus } from '../types/events';
import type { Repository } from '../types/repository';
import type { Services } from '../types/service';
import { newIssueService } from './issue';
import { newRunService } from './run';

export * from './issue';
export * from './pipeline';
export * from './run';
export * from './scheduler';
export * from './supervisor';
export * from './sync';

/** Build every service over the repositories plus shared dependencies. */
export function createServices(repo: Repository, deps: { bus?: EventBus }): Services {
    return {
        issue: newIssueService(repo, deps),
        run: newRunService(repo),
    };
}
