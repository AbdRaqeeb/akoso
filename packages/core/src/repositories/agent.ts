/** Agent SQL: the `agents` table, one row per project + agent name. SQL only. */

import { dumps, loads, nowIso } from '@akoso/shared';
import type { Agent, AgentRepository, AgentSource, AgentStore, AgentSyncInput } from '../types/agent';

interface AgentRow {
    project: string;
    name: string;
    role: string;
    runner: string;
    model: string;
    skills: string;
    manager: string | null;
    timeout_min: number;
    instructions: string;
    paused: number;
    source: AgentSource;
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
    instructions: row.instructions,
    paused: Boolean(row.paused),
    source: row.source,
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
                project, name, role, runner, model, skills, manager, timeout_min, instructions,
                paused, source, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
             ON CONFLICT(project, name) DO UPDATE SET
                role = excluded.role,
                runner = excluded.runner,
                model = excluded.model,
                skills = excluded.skills,
                manager = excluded.manager,
                timeout_min = excluded.timeout_min,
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
                            project, name, role, runner, model, skills, manager, timeout_min, instructions,
                            paused, source, created_at, updated_at
                         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
                        [
                            project,
                            input.name,
                            input.role,
                            input.runner,
                            input.model,
                            dumps(input.skills),
                            input.manager ?? null,
                            input.timeoutMin,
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
                            instructions = ?, source = ?, updated_at = ?
                         WHERE project = ? AND name = ?`,
                        [
                            input.role,
                            input.runner,
                            input.model,
                            dumps(input.skills),
                            input.manager ?? null,
                            input.timeoutMin,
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

    return { list, get, upsert, setPaused, sync };
}
