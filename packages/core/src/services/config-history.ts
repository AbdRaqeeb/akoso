/**
 * Config history service (T28): records every config/agent/settings write,
 * lists/filters snapshots and rolls a snapshot back through the normal config
 * write path (which records a new history entry for the rollback itself).
 */

import {
    type ConfigHistorySink,
    type ConfigWriteOptions,
    getProject,
    projectForPath,
    restoreAgentFile,
    restoreProjectConfig,
    saveSettings,
    unifiedDiff,
} from '@akoso/config';
import { appError, isAppError } from '@akoso/shared';
import { newAgentRepository } from '../repositories/agent';
import { newConfigHistoryRepository } from '../repositories/config-history';
import type { AgentRepository } from '../types/agent';
import type {
    ConfigHistoryEntry,
    ConfigHistoryFilter,
    ConfigHistoryRecordInput,
    ConfigHistoryRollbackResult,
    ConfigHistoryService,
    ConfigHistoryServiceInput,
} from '../types/config-history';
import { newAgentService } from './agent';

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

export function newConfigHistoryService(input: ConfigHistoryServiceInput): ConfigHistoryService {
    const db = input.db;
    const history = input.history ?? newConfigHistoryRepository({ DB: db });
    const agentsRepo: AgentRepository = input.agents ?? newAgentRepository({ DB: db });

    function resolveProject(repo?: string | null, explicit?: string | null): string | null {
        if (explicit !== undefined) return explicit;
        if (!repo || !db) return null;
        return projectForPath(db, repo)?.name ?? null;
    }

    function record(change: ConfigHistoryRecordInput): ConfigHistoryEntry {
        const project = resolveProject(change.repo ?? null, change.project);
        const previous = change.previous ?? null;
        const who = (change.actor ?? change.who ?? 'system')?.trim() || 'system';
        return history.create({
            project,
            target: change.target,
            path: change.path,
            snapshot: change.snapshot,
            previous,
            diff: change.diff ?? unifiedDiff(previous, change.snapshot, change.path),
            who,
            action: change.action ?? '',
            message: change.message ?? '',
        });
    }

    function syncAgents(projectName: string, repoPath: string): void {
        newAgentService({ agents: agentsRepo }).sync({ name: projectName, path: repoPath });
    }

    function rollback(id: number, actor?: string | null): ConfigHistoryRollbackResult {
        const restored = history.require(id);
        const who = actor?.trim() || 'system';
        const label = `rollback of history #${id}`;
        const recorded: ConfigHistoryEntry[] = [];
        const capture: ConfigHistorySink = {
            record(change) {
                const entry = record(change);
                recorded.push(entry);
                return entry;
            },
        };

        if (restored.target === 'settings') {
            let parsed: unknown;
            try {
                parsed = JSON.parse(restored.snapshot);
            } catch {
                throw appError('config-history/invalid', `history entry ${id} has an invalid settings snapshot`);
            }
            if (!isObject(parsed)) {
                throw appError('config-history/invalid', `history entry ${id} has an invalid settings snapshot`);
            }
            const options: ConfigWriteOptions = {
                history: capture,
                actor: who,
                project: null,
                action: label,
                message: `restored settings from history #${id}`,
            };
            saveSettings(parsed as unknown as Parameters<typeof saveSettings>[0], options);
        } else {
            if (!restored.project) {
                throw appError('config-history/invalid', `history entry ${id} is not linked to a project`);
            }
            const row = getProject(db, restored.project);
            if (!row) {
                throw appError('config-history/not-found', `project "${restored.project}" is no longer registered`);
            }
            const options: ConfigWriteOptions = {
                history: capture,
                actor: who,
                project: row.name,
                action: label,
                message: `restored ${restored.path} from history #${id}`,
            };
            try {
                if (restored.target === 'config') {
                    restoreProjectConfig(row.path, restored.snapshot, options);
                } else if (restored.target === 'agent') {
                    restoreAgentFile(row.path, restored.path, restored.snapshot, options);
                } else {
                    throw appError('config-history/invalid', `unknown config history target: ${restored.target}`);
                }
            } catch (error) {
                if (isAppError(error)) throw error;
                const message = error instanceof Error ? error.message : String(error);
                throw appError('config-history/invalid', `cannot roll back history #${id}: ${message}`);
            }
            syncAgents(row.name, row.path);
        }

        const entry = recorded[0];
        if (!entry) {
            throw appError('config-history/invalid', `rollback of history #${id} wrote nothing`);
        }
        input.activity?.create({
            project: restored.project,
            task: null,
            actor: who,
            kind: 'config.rolled_back',
            message: `rolled back ${restored.path} to history #${id}`,
            data: { entryId: id, newEntryId: entry.id, target: restored.target, path: restored.path },
        });
        return { entry, restored };
    }

    return {
        record,
        list: (filter?: ConfigHistoryFilter) => history.list(filter),
        get: (id: number) => history.get(id),
        require: (id: number) => history.require(id),
        rollback,
    };
}
