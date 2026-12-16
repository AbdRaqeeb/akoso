/** External agent sessions discovered by runner adapters (read-only). */

import type { ExternalSession, ExternalSessionEvent } from '@akoso/adapter-sdk';
import type { AccessUser } from './access';
import type { Registry } from './registry';

export interface SessionInfo extends ExternalSession {
    /** Runner adapter id and display name that discovered the session. */
    runner: string;
    runnerName: string;
    /** Registered project whose path contains the session cwd, if any and visible. */
    project: string | null;
}

export interface SessionDetail extends SessionInfo {
    events: ExternalSessionEvent[];
}

export interface SessionList {
    sessions: SessionInfo[];
    unregistered: SessionInfo[];
    at: string;
}

export interface SessionListOptions {
    /** Only sessions matched to this registered project (route checks access first). */
    project?: string;
}

export interface SessionServiceInput {
    registry: Pick<Registry, 'runners'>;
    /** All registered projects, not filtered by user; the service filters by visibility. */
    projects: () => { name: string; path: string }[];
    /** Project names the user may view. */
    visibleProjects: (user: AccessUser) => string[];
}

export interface SessionService {
    list(user: AccessUser, options?: SessionListOptions): Promise<SessionList>;
    detail(user: AccessUser, id: string): Promise<SessionDetail>;
}
