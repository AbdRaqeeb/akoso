/** Chat messages and session state: SQL only. */

import type { Database } from '@akoso/db';
import { nowIso } from '@akoso/shared';
import type {
    ChatMessage,
    ChatMessageCreate,
    ChatMessagePatch,
    ChatRepository,
    ChatState,
    ChatStateSave,
} from '../types/chat';
import type { RunEvent } from '../types/run';

interface MessageRow {
    id: number;
    project: string;
    role: string;
    text: string;
    events: string;
    cost_usd: number;
    input_tokens: number;
    output_tokens: number;
    cache_tokens: number;
    runner: string | null;
    model: string | null;
    session_id: string | null;
    status: string;
    error: string | null;
    author: string;
    author_user_id: string | null;
    created_at: string;
    updated_at: string;
}

interface StateRow {
    project: string;
    session_id: string | null;
    status: string;
    runner: string;
    model: string;
    error: string | null;
    updated_at: string;
}

const parseEvents = (value: string): RunEvent[] => {
    try {
        const parsed = JSON.parse(value || '[]');
        return Array.isArray(parsed) ? (parsed as RunEvent[]) : [];
    } catch {
        return [];
    }
};

const toMessage = (r: MessageRow): ChatMessage => ({
    id: r.id,
    project: r.project,
    role: r.role as ChatMessage['role'],
    text: r.text,
    events: parseEvents(r.events),
    costUsd: r.cost_usd,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    cacheTokens: r.cache_tokens,
    runner: r.runner,
    model: r.model,
    sessionId: r.session_id,
    status: r.status as ChatMessage['status'],
    error: r.error,
    author: r.author,
    authorUserId: r.author_user_id,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
});

const toState = (r: StateRow): ChatState => ({
    project: r.project,
    sessionId: r.session_id,
    status: r.status as ChatState['status'],
    runner: r.runner,
    model: r.model,
    error: r.error,
    updatedAt: r.updated_at,
});

export function newChatRepository({ DB }: { DB: Database }): ChatRepository {
    const db = DB;

    function listMessages(project: string): ChatMessage[] {
        const rows = db.query('SELECT * FROM chat_messages WHERE project = ? ORDER BY id').all(project) as MessageRow[];
        return rows.map(toMessage);
    }

    function getMessage(id: number): ChatMessage | undefined {
        const row = db.query('SELECT * FROM chat_messages WHERE id = ?').get(id) as MessageRow | null;
        return row ? toMessage(row) : undefined;
    }

    function createMessage(input: ChatMessageCreate): ChatMessage {
        const now = input.createdAt ?? nowIso();
        const row = db
            .query(
                `INSERT INTO chat_messages (
                    project, role, text, events, cost_usd, input_tokens, output_tokens, cache_tokens,
                    runner, model, session_id, status, error, author, author_user_id, created_at, updated_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 RETURNING *`
            )
            .get(
                input.project,
                input.role,
                input.text ?? '',
                JSON.stringify(input.events ?? []),
                input.costUsd ?? 0,
                input.inputTokens ?? 0,
                input.outputTokens ?? 0,
                input.cacheTokens ?? 0,
                input.runner ?? null,
                input.model ?? null,
                input.sessionId ?? null,
                input.status ?? 'done',
                input.error ?? null,
                input.author ?? '',
                input.authorUserId ?? null,
                now,
                input.updatedAt ?? now
            ) as MessageRow;
        return toMessage(row);
    }

    function updateMessage(id: number, patch: ChatMessagePatch): ChatMessage {
        const current = getMessage(id);
        if (!current) throw new Error(`no chat message ${id}`);
        db.run(
            `UPDATE chat_messages SET
                text = ?, events = ?, cost_usd = ?, input_tokens = ?, output_tokens = ?, cache_tokens = ?,
                runner = ?, model = ?, session_id = ?, status = ?, error = ?, updated_at = ?
             WHERE id = ?`,
            [
                patch.text ?? current.text,
                JSON.stringify(patch.events ?? current.events),
                patch.costUsd ?? current.costUsd,
                patch.inputTokens ?? current.inputTokens,
                patch.outputTokens ?? current.outputTokens,
                patch.cacheTokens ?? current.cacheTokens,
                patch.runner === undefined ? current.runner : patch.runner,
                patch.model === undefined ? current.model : patch.model,
                patch.sessionId === undefined ? current.sessionId : patch.sessionId,
                patch.status ?? current.status,
                patch.error === undefined ? current.error : patch.error,
                patch.updatedAt ?? nowIso(),
                id,
            ]
        );
        return getMessage(id) as ChatMessage;
    }

    function deleteMessages(project: string): void {
        db.run('DELETE FROM chat_messages WHERE project = ?', [project]);
    }

    function getState(project: string): ChatState | undefined {
        const row = db.query('SELECT * FROM chat_state WHERE project = ?').get(project) as StateRow | null;
        return row ? toState(row) : undefined;
    }

    function saveState(input: ChatStateSave): ChatState {
        const updatedAt = input.updatedAt ?? nowIso();
        const row = db
            .query(
                `INSERT INTO chat_state (project, session_id, status, runner, model, error, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(project) DO UPDATE SET
                    session_id = excluded.session_id,
                    status = excluded.status,
                    runner = excluded.runner,
                    model = excluded.model,
                    error = excluded.error,
                    updated_at = excluded.updated_at
                 RETURNING *`
            )
            .get(
                input.project,
                input.sessionId,
                input.status,
                input.runner,
                input.model,
                input.error,
                updatedAt
            ) as StateRow;
        return toState(row);
    }

    return { listMessages, getMessage, createMessage, updateMessage, deleteMessages, getState, saveState };
}
