/**
 * Per-project chat: messages from the person and the assistant, plus the
 * runner session state. Events are the same shape as run events.
 */

import type { ResolvedProject } from '@akoso/config';
import type { Registry } from './registry';
import type { RunEvent } from './run';
import type { SecretService } from './secret';

export type ChatRole = 'user' | 'assistant' | 'system';
export type ChatMessageStatus = 'done' | 'running' | 'failed' | 'stopped';
export type ChatStatus = 'idle' | 'running' | 'failed';

export interface ChatMessage {
    id: number;
    project: string;
    role: ChatRole;
    text: string;
    events: RunEvent[];
    costUsd: number;
    inputTokens: number;
    outputTokens: number;
    cacheTokens: number;
    runner: string | null;
    model: string | null;
    sessionId: string | null;
    status: ChatMessageStatus;
    error: string | null;
    author: string;
    authorUserId: string | null;
    createdAt: string;
    updatedAt: string;
}

export interface ChatMessageCreate {
    project: string;
    role: ChatRole;
    text?: string;
    events?: RunEvent[];
    costUsd?: number;
    inputTokens?: number;
    outputTokens?: number;
    cacheTokens?: number;
    runner?: string | null;
    model?: string | null;
    sessionId?: string | null;
    status?: ChatMessageStatus;
    error?: string | null;
    author?: string;
    authorUserId?: string | null;
    createdAt?: string;
    updatedAt?: string;
}

export interface ChatMessagePatch {
    text?: string;
    events?: RunEvent[];
    costUsd?: number;
    inputTokens?: number;
    outputTokens?: number;
    cacheTokens?: number;
    runner?: string | null;
    model?: string | null;
    sessionId?: string | null;
    status?: ChatMessageStatus;
    error?: string | null;
    updatedAt?: string;
}

export interface ChatState {
    project: string;
    sessionId: string | null;
    status: ChatStatus;
    runner: string;
    model: string;
    error: string | null;
    updatedAt: string;
}

export interface ChatStateSave {
    project: string;
    sessionId: string | null;
    status: ChatStatus;
    runner: string;
    model: string;
    error: string | null;
    updatedAt?: string;
}

export interface ChatRepository {
    listMessages(project: string): ChatMessage[];
    getMessage(id: number): ChatMessage | undefined;
    createMessage(input: ChatMessageCreate): ChatMessage;
    updateMessage(id: number, patch: ChatMessagePatch): ChatMessage;
    deleteMessages(project: string): void;

    getState(project: string): ChatState | undefined;
    saveState(input: ChatStateSave): ChatState;
}

export interface ChatView {
    project: string;
    status: ChatStatus;
    sessionId: string | null;
    runner: string;
    model: string;
    error: string | null;
    updatedAt: string | null;
    messages: ChatMessage[];
}

export interface ChatSendInput {
    author?: string;
    authorUserId?: string | null;
}

export interface ChatSendResult {
    /** The stored user message. */
    message: ChatMessage;
    chat: ChatView;
}

export interface ChatService {
    get(project: ResolvedProject): ChatView;
    send(project: ResolvedProject, message: string, input?: ChatSendInput): ChatSendResult;
    /** Clear the transcript and forget the runner session. */
    reset(project: ResolvedProject): ChatView;
}

export interface ChatServiceInput {
    chat: ChatRepository;
    registry: Registry;
    /** Project secrets for env injection and masking (T32). */
    secrets?: SecretService;
    /** Parent folder for per-turn logs and events. Default `<data>/chat`. */
    chatRoot?: string;
    /** Called after every message or state write (wired to the change feed). */
    onChange?: () => void;
}
