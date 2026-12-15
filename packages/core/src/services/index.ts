import type { EventBus } from '../events';
import type { Repository } from '../types/repository';
import type { Services } from '../types/service';
import { newIssueService } from './issue';
import { newRunService } from './run';

export { newIssueService, newIssueServiceFromDb } from './issue';
export { eventText, newRunService, toRunEvent } from './run';

/** Build every service over the repositories plus shared dependencies. */
export function createServices(repo: Repository, deps: { bus?: EventBus }): Services {
    return {
        issue: newIssueService(repo, deps),
        run: newRunService(repo),
    };
}
