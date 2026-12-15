import type { Database } from '@alakoso/db';
import type { Repository } from '../types/repository';
import { newIssueRepository } from './issue';
import { newRunRepository } from './run';

export { newIssueRepository, lockOwner, lockIsStale } from './issue';
export { newRunRepository } from './run';

/** Build every repository over one database handle. */
export function createRepositories(DB: Database): Repository {
    return {
        issue: newIssueRepository({ DB }),
        run: newRunRepository({ DB }),
    };
}
