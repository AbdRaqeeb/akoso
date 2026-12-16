/** Agent session SQL: the `agent_sessions` table. SQL only. */

import { nowIso } from '@akoso/shared';
import type {
    AgentSession,
    AgentSessionRepository,
    AgentSessionSaveInput,
    AgentSessionStatus,
    AgentSessionStore,
} from '../types/agent-session';

interface AgentSessionRow {
    id: number;
    project: string;
    agent: string;
    issue_key: string;
    runner: string;
    model: string;
    session_id: string;
    status: AgentSessionStatus;
    created_at: string;
    updated_at: string;
    last_used_at: string | null;
}

const normalizeIssueKey = (issueKey?: string | null): string => (issueKey ?? '').trim();

const toSession = (row: AgentSessionRow): AgentSession => ({
    id: row.id,
    project: row.project,
    agent: row.agent,
    issueKey: row.issue_key,
    runner: row.runner,
    model: row.model,
    sessionId: row.session_id,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastUsedAt: row.last_used_at,
});

export function newAgentSessionRepository({ DB }: AgentSessionStore): AgentSessionRepository {
    const db = DB;

    function get(project: string, agent: string, issueKey?: string | null): AgentSession | undefined {
        const row = db
            .query('SELECT * FROM agent_sessions WHERE project = ? AND agent = ? AND issue_key = ?')
            .get(project, agent, normalizeIssueKey(issueKey)) as AgentSessionRow | null;
        return row ? toSession(row) : undefined;
    }

    function list(filter: { project?: string; agent?: string } = {}): AgentSession[] {
        const where: string[] = [];
        const args: string[] = [];
        if (filter.project) {
            where.push('project = ?');
            args.push(filter.project);
        }
        if (filter.agent) {
            where.push('agent = ?');
            args.push(filter.agent);
        }
        const sql = `SELECT * FROM agent_sessions ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id`;
        return (db.query(sql).all(...args) as AgentSessionRow[]).map(toSession);
    }

    function save(input: AgentSessionSaveInput): AgentSession {
        const at = input.at ?? nowIso();
        const issueKey = normalizeIssueKey(input.issueKey);
        const row = db
            .query(
                `INSERT INTO agent_sessions (
                    project, agent, issue_key, runner, model, session_id, status,
                    created_at, updated_at, last_used_at
                 ) VALUES (?, ?, ?, ?, ?, ?, 'usable', ?, ?, ?)
                 ON CONFLICT(project, agent, issue_key) DO UPDATE SET
                    runner = excluded.runner,
                    model = excluded.model,
                    session_id = excluded.session_id,
                    status = 'usable',
                    updated_at = excluded.updated_at,
                    last_used_at = excluded.last_used_at
                 RETURNING *`
            )
            .get(
                input.project,
                input.agent,
                issueKey,
                input.runner,
                input.model ?? '',
                input.sessionId.trim(),
                at,
                at,
                at
            ) as AgentSessionRow;
        return toSession(row);
    }

    function touch(id: number, at?: string): AgentSession | undefined {
        const row = db
            .query('UPDATE agent_sessions SET last_used_at = ? WHERE id = ? RETURNING *')
            .get(at ?? nowIso(), id) as AgentSessionRow | null;
        return row ? toSession(row) : undefined;
    }

    function markFailed(
        project: string,
        agent: string,
        issueKey?: string | null,
        at?: string
    ): AgentSession | undefined {
        const row = db
            .query(
                `UPDATE agent_sessions SET status = 'failed', updated_at = ?
                 WHERE project = ? AND agent = ? AND issue_key = ?
                 RETURNING *`
            )
            .get(at ?? nowIso(), project, agent, normalizeIssueKey(issueKey)) as AgentSessionRow | null;
        return row ? toSession(row) : undefined;
    }

    function clear(project: string, agent: string, issueKey?: string | null): boolean {
        const result = db.run('DELETE FROM agent_sessions WHERE project = ? AND agent = ? AND issue_key = ?', [
            project,
            agent,
            normalizeIssueKey(issueKey),
        ]);
        return result.changes > 0;
    }

    function clearForAgent(project: string, agent: string): number {
        return db.run('DELETE FROM agent_sessions WHERE project = ? AND agent = ?', [project, agent]).changes;
    }

    function clearForProject(project: string): number {
        return db.run('DELETE FROM agent_sessions WHERE project = ?', [project]).changes;
    }

    return { get, list, save, touch, markFailed, clear, clearForAgent, clearForProject };
}
