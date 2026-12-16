/** Config history (T28): snapshots of every config file/settings write, with diff and attribution. */

import type { ConfigWriteTarget } from '@akoso/config';
import type { Database } from '@akoso/db';
import type { ActivityRepository } from './activity';
import type { AgentRepository } from './agent';

export type ConfigHistoryTarget = ConfigWriteTarget;

export interface ConfigHistoryEntry {
    id: number;
    /** Registered project name, or null for global settings. */
    project: string | null;
    target: ConfigHistoryTarget;
    /** Repo-relative config/agent path, or `settings.json` for global settings. */
    path: string;
    /** Full content after the write. */
    snapshot: string;
    /** Full content before the write, or null when the file did not exist. */
    previous: string | null;
    /** Unified diff previous -> snapshot. */
    diff: string;
    /** Who made the change: user name/email, cli, system or agent name. */
    who: string | null;
    action: string;
    message: string;
    createdAt: string;
}

export interface NewConfigHistory {
    project?: string | null;
    target: ConfigHistoryTarget;
    path: string;
    snapshot: string;
    previous?: string | null;
    diff?: string;
    who?: string | null;
    action?: string;
    message?: string;
    createdAt?: string;
}

export interface ConfigHistoryFilter {
    project?: string;
    projects?: string[];
    /** Include project-less global settings entries when filtering by `projects`. */
    includeGlobal?: boolean;
    target?: ConfigHistoryTarget;
    limit?: number;
}

export interface ConfigHistoryRepository {
    create(input: NewConfigHistory): ConfigHistoryEntry;
    get(id: number): ConfigHistoryEntry | null;
    require(id: number): ConfigHistoryEntry;
    list(filter?: ConfigHistoryFilter): ConfigHistoryEntry[];
}

/** Input accepted by the service's `record`; diff is computed when omitted. */
export interface ConfigHistoryRecordInput {
    repo?: string | null;
    project?: string | null;
    target: ConfigHistoryTarget;
    path: string;
    snapshot: string;
    previous?: string | null;
    diff?: string;
    actor?: string | null;
    who?: string | null;
    action?: string;
    message?: string;
}

export interface ConfigHistoryRollbackResult {
    /** The new history entry recorded by the rollback write. */
    entry: ConfigHistoryEntry;
    /** The entry whose snapshot was restored. */
    restored: ConfigHistoryEntry;
}

export interface ConfigHistoryService {
    record(input: ConfigHistoryRecordInput): ConfigHistoryEntry;
    list(filter?: ConfigHistoryFilter): ConfigHistoryEntry[];
    get(id: number): ConfigHistoryEntry | null;
    require(id: number): ConfigHistoryEntry;
    /** Restore the entry's snapshot through the normal write path, recording a new rollback entry. */
    rollback(id: number, actor?: string | null): ConfigHistoryRollbackResult;
}

export interface ConfigHistoryServiceInput {
    db: Database;
    history?: ConfigHistoryRepository;
    agents?: AgentRepository;
    activity?: ActivityRepository;
}
