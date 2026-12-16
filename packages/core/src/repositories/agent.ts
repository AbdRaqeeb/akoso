/** Agent SQL: the `agents` table, one row per project + agent name. SQL only. */

import { dumps, loads, nowIso } from '@akoso/shared';
import type {
    Agent,
    AgentRepository,
    AgentSource,
    AgentStore,
    AgentSyncInput,
    AgentWakeClaim,
    McpConfig,
    WakeTrigger,
} from '../types/agent';

interface AgentRow {
    project: string;
    name: string;
    role: string;
    runner: string;
    model: string;
    skills: string;
    manager: string | null;
    timeout_min: number;
    heartbeat_min: number;
    wake_triggers: string;
    mcp: string;
    instructions: string;
    paused: number;
    source: AgentSource;
    last_heartbeat_at: string | null;
    last_wake_at: string | null;
    last_comment_id: number;
    last_approval_id: number;
    last_assigned_ids: string;
    created_at: string;
    updated_at: string;
}

const toAgent = (row: AgentRow): Agent => ({
    project: row.project,
    name: row.name,
    role: row.role,
    runner: row.runner,
    model: row.model,
    skills: loads<string[]>(row.skills, []),
    manager: row.manager,
    timeoutMin: row.timeout_min,
    heartbeatMin: row.heartbeat_min ?? 0,
    wakeTriggers: loads<WakeTrigger[]>(row.wake_triggers, []),
    mcp: loads<McpConfig>(row.mcp, {}),
    instructions: row.instructions,
    paused: Boolean(row.paused),
    source: row.source,
    lastHeartbeatAt: row.last_heartbeat_at ?? null,
    lastWakeAt: row.last_wake_at ?? null,
    lastCommentId: row.last_comment_id ?? 0,
    lastApprovalId: row.last_approval_id ?? 0,
    lastAssignedIds: loads<number[]>(row.last_assigned_ids, []),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
});

function sameFields(row: AgentRow, input: AgentSyncInput): boolean {
    return (
        row.role === input.role &&
        row.runner === input.runner &&
        row.model === input.model &&
        dumps(loads<string[]>(row.skills, [])) === dumps(input.skills) &&
        (row.manager ?? null) === (input.manager ?? null) &&
        row.timeout_min === input.timeoutMin &&
        row.heartbeat_min === input.heartbeatMin &&
        dumps(loads<WakeTrigger[]>(row.wake_triggers, [])) === dumps(input.wakeTriggers) &&
        dumps(loads<McpConfig>(row.mcp, {})) === dumps(input.mcp ?? {}) &&
        row.instructions === input.instructions &&
        row.source === input.source
    );
}

export function newAgentRepository({ DB }: AgentStore): AgentRepository {
    const db = DB;

    function list(project: string): Agent[] {
        const rows = db.query('SELECT * FROM agents WHERE project = ? ORDER BY name').all(project) as AgentRow[];
        return rows.map(toAgent);
    }

    function get(project: string, name: string): Agent | null {
        const row = db
            .query('SELECT * FROM agents WHERE project = ? AND name = ?')
            .get(project, name) as AgentRow | null;
        return row ? toAgent(row) : null;
    }

    function upsert(project: string, input: AgentSyncInput): Agent {
        const now = nowIso();
        db.run(
            `INSERT INTO agents (
                project, name, role, runner, model, skills, manager, timeout_min,
                heartbeat_min, wake_triggers, mcp, instructions, paused, source, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
             ON CONFLICT(project, name) DO UPDATE SET
                role = excluded.role,
                runner = excluded.runner,
                model = excluded.model,
                skills = excluded.skills,
                manager = excluded.manager,
                timeout_min = excluded.timeout_min,
                heartbeat_min = excluded.heartbeat_min,
                wake_triggers = excluded.wake_triggers,
                mcp = excluded.mcp,
                instructions = excluded.instructions,
                source = excluded.source,
                updated_at = excluded.updated_at`,
            [
                project,
                input.name,
                input.role,
                input.runner,
                input.model,
                dumps(input.skills),
                input.manager ?? null,
                input.timeoutMin,
                input.heartbeatMin,
                dumps(input.wakeTriggers),
                dumps(input.mcp ?? {}),
                input.instructions,
                input.source,
                now,
                now,
            ]
        );
        return get(project, input.name) as Agent;
    }

    function setPaused(project: string, name: string, paused: boolean): Agent | null {
        const result = db.run('UPDATE agents SET paused = ?, updated_at = ? WHERE project = ? AND name = ?', [
            paused ? 1 : 0,
            nowIso(),
            project,
            name,
        ]);
        return result.changes > 0 ? get(project, name) : null;
    }

    function markWoken(project: string, name: string, claim: AgentWakeClaim): boolean {
        const expected = claim.expected;
        const next = claim.next;
        const result = db.run(
            `UPDATE agents SET
                last_heartbeat_at = ?, last_wake_at = ?, last_comment_id = ?,
                last_approval_id = ?, last_assigned_ids = ?
             WHERE project = ? AND name = ? AND paused = 0
               AND last_heartbeat_at IS ? AND last_wake_at IS ?
               AND last_comment_id = ? AND last_approval_id = ? AND last_assigned_ids = ?`,
            [
                next.lastHeartbeatAt,
                next.lastWakeAt,
                next.lastCommentId,
                next.lastApprovalId,
                dumps(next.lastAssignedIds),
                project,
                name,
                expected.lastHeartbeatAt,
                expected.lastWakeAt,
                expected.lastCommentId,
                expected.lastApprovalId,
                dumps(expected.lastAssignedIds),
            ]
        );
        return result.changes > 0;
    }

    function sync(project: string, inputs: AgentSyncInput[]): Agent[] {
        const apply = db.transaction(() => {
            const existing = new Map(
                (db.query('SELECT * FROM agents WHERE project = ?').all(project) as AgentRow[]).map((row) => [
                    row.name,
                    row,
                ])
            );
            const keep = new Set(inputs.map((input) => input.name));
            const now = nowIso();
            for (const input of inputs) {
                const row = existing.get(input.name);
                if (!row) {
                    db.run(
                        `INSERT INTO agents (
                            project, name, role, runner, model, skills, manager, timeout_min,
                            heartbeat_min, wake_triggers, mcp, instructions, paused, source, created_at, updated_at
                         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
                        [
                            project,
                            input.name,
                            input.role,
                            input.runner,
                            input.model,
                            dumps(input.skills),
                            input.manager ?? null,
                            input.timeoutMin,
                            input.heartbeatMin,
                            dumps(input.wakeTriggers),
                            dumps(input.mcp ?? {}),
                            input.instructions,
                            input.source,
                            now,
                            now,
                        ]
                    );
                } else if (!sameFields(row, input)) {
                    db.run(
                        `UPDATE agents SET
                            role = ?, runner = ?, model = ?, skills = ?, manager = ?, timeout_min = ?,
                            heartbeat_min = ?, wake_triggers = ?, mcp = ?, instructions = ?, source = ?, updated_at = ?
                         WHERE project = ? AND name = ?`,
                        [
                            input.role,
                            input.runner,
                            input.model,
                            dumps(input.skills),
                            input.manager ?? null,
                            input.timeoutMin,
                            input.heartbeatMin,
                            dumps(input.wakeTriggers),
                            dumps(input.mcp ?? {}),
                            input.instructions,
                            input.source,
                            now,
                            project,
                            input.name,
                        ]
                    );
                }
            }
            for (const name of existing.keys()) {
                if (!keep.has(name)) db.run('DELETE FROM agents WHERE project = ? AND name = ?', [project, name]);
            }
        });
        apply.immediate();
        return list(project);
    }

    return { list, get, upsert, setPaused, markWoken, sync };
}
