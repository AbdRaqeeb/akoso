/**
 * Per-project chat agent, ported from aroom's chat.py.
 *
 * A chat turn runs in the project's main checkout (not a task worktree) with
 * read-only instructions on the first message. Turns are separate from task
 * runs: messages, their events and cost live in `chat_messages`, and the
 * runner session id and turn status live in `chat_state`. One turn at a time
 * per project; the second message resumes the first runner session.
 */

import { join } from 'node:path';
import type { McpConfig, RunnerAdapter } from '@akoso/adapter-sdk';
import { type ResolvedProject, readAgentFiles } from '@akoso/config';
import { appError, dataDir, logger, nowIso } from '@akoso/shared';
import { startRun } from '../runner-host';
import type {
    ChatMessageStatus,
    ChatRepository,
    ChatSendInput,
    ChatSendResult,
    ChatService,
    ChatServiceInput,
    ChatView,
} from '../types/chat';
import type { RunEvent } from '../types/run';
import { resolveMcpServers } from './mcp';
import { appendEvent, eventText, maskRunnerEvent, maskRunResult, toRunEvent } from './run';
import { newSecretMasker } from './secret';
import { syncSkillsForAgent } from './skills';

export interface ChatAgentConfig {
    runnerId: string;
    model: string;
    timeoutMin: number;
    timeoutMs: number;
}

/** The chat agent role: `agents.chat`, falling back to the builder's runner/model. */
export function chatAgentFor(project: ResolvedProject): ChatAgentConfig {
    const chat = project.agents?.chat;
    const builder = project.agents?.builder;
    const runnerId = (chat?.runner || builder?.runner || 'claude').trim() || 'claude';
    const model = (chat?.model || builder?.model || '').trim();
    const raw = Number(chat?.timeout_min ?? 10);
    const timeoutMin = Number.isFinite(raw) && raw > 0 ? raw : 10;
    return { runnerId, model, timeoutMin, timeoutMs: Math.round(timeoutMin * 60_000) };
}

/** First prompt: read-only instructions, unless the person asks for changes. */
export function chatPrompt(project: Pick<ResolvedProject, 'project' | 'repo'>, message: string): string {
    return [
        `You are the Akoso project assistant for ${project.project}, working in ${project.repo}.`,
        'You may read files, search, and run read-only commands. Do not edit files, commit, merge, push, or change configuration unless the user explicitly asks.',
        'Be concise and concrete. Use Markdown where useful.',
        '',
        `User: ${message}`,
    ].join('\n');
}

/** Skills and MCP servers from a `.akoso/agents/chat.md` file (or a role: chat file), if present. */
function chatAgentFile(project: ResolvedProject): { name: string; skills: string[]; mcp: McpConfig } {
    const files = readAgentFiles(project.repo);
    const file = files.find((agent) => agent.name === 'chat') ?? files.find((agent) => agent.role === 'chat');
    return { name: file?.name ?? 'chat', skills: file?.skills ?? [], mcp: file?.mcp ?? {} };
}

export function newChatService(input: ChatServiceInput): ChatService {
    const store: ChatRepository = input.chat;
    const registry = input.registry;
    const root = input.chatRoot ?? join(dataDir(), 'chat');
    const onChange = input.onChange ?? (() => {});
    const active = new Set<string>();

    function view(project: ResolvedProject): ChatView {
        const spec = chatAgentFor(project);
        const state = store.getState(project.project);
        return {
            project: project.project,
            status: state?.status ?? 'idle',
            sessionId: state?.sessionId ?? null,
            runner: spec.runnerId,
            model: spec.model,
            error: state?.error ?? null,
            updatedAt: state?.updatedAt ?? null,
            messages: store.listMessages(project.project),
        };
    }

    /** A turn cannot survive a server restart: mark a stale running turn failed. */
    function reconcile(project: string): void {
        if (active.has(project)) return;
        const state = store.getState(project);
        if (state?.status !== 'running') return;
        const now = nowIso();
        for (const message of store.listMessages(project)) {
            if (message.status !== 'running') continue;
            store.updateMessage(message.id, {
                status: 'failed',
                error: 'interrupted by restart',
                text: message.text || 'Chat failed: interrupted by restart',
                updatedAt: now,
            });
        }
        store.saveState({ ...state, status: 'failed', error: 'interrupted by restart', updatedAt: now });
    }

    async function runTurn(args: {
        project: ResolvedProject;
        runner: RunnerAdapter;
        spec: ChatAgentConfig;
        assistantId: number;
        message: string;
        first: boolean;
        resumeSession: string | null;
    }): Promise<void> {
        const { project, runner, spec, assistantId, message, first, resumeSession } = args;
        const artifactDir = join(root, project.project, String(assistantId));
        const events: RunEvent[] = [];
        const started = Date.now();
        let sessionId: string | null = resumeSession;
        let status: ChatMessageStatus = 'failed';
        let failure: string | null = null;
        let skillSync: ReturnType<typeof syncSkillsForAgent> = null;
        let masker = newSecretMasker({});
        const chatAgent = chatAgentFile(project);
        let mcp: McpConfig = {};

        function record(raw: Omit<RunEvent, 'ts'>): void {
            const event = masker.isEmpty
                ? raw
                : {
                      ...raw,
                      text: masker.text(raw.text),
                      ...(raw.detail !== undefined ? { detail: masker.data(raw.detail) } : {}),
                  };
            const stored = appendEvent(artifactDir, event);
            events.push(stored);
            store.updateMessage(assistantId, { events, updatedAt: stored.ts });
            onChange();
        }

        try {
            let secretValues: Record<string, string> = {};
            if (input.secrets) {
                secretValues = await input.secrets.resolveValues(project.project);
                masker = newSecretMasker(secretValues);
            }
            mcp = resolveMcpServers(chatAgent.mcp, secretValues, { project: project.project, agent: chatAgent.name });
            record({
                actor: 'chat',
                kind: 'start',
                text: `${runner.id}${spec.model ? ` · ${spec.model}` : ''}`,
            });
            skillSync = syncSkillsForAgent({
                cwd: project.repo,
                agent: { name: chatAgent.name, skills: chatAgent.skills },
                projectPath: project.repo,
                runner,
            });
            const handle = startRun(
                runner,
                {
                    role: 'chat',
                    prompt: first ? chatPrompt(project, message) : message,
                    cwd: project.repo,
                    artifactDir,
                    extraDirs: [],
                    model: spec.model || undefined,
                    timeoutMs: spec.timeoutMs,
                    env: {
                        ...secretValues,
                        AKOSO_PROJECT: project.project,
                        AKOSO_TASK: 'chat',
                        AKOSO_RUN_ID: String(assistantId),
                        AKOSO_WORKTREE: project.repo,
                        AKOSO_RUN_DIR: artifactDir,
                    },
                    ...(Object.keys(mcp).length ? { mcp } : {}),
                    resumeSession: resumeSession ?? undefined,
                    project: project.project,
                    task: 'chat',
                    runId: assistantId,
                },
                {
                    envScript: project.isolation?.env_script || undefined,
                    mask: (text) => masker.text(text),
                    maskValue: (value) => masker.data(value),
                }
            );
            for await (const rawEvent of handle.events) {
                const event = maskRunnerEvent(rawEvent, masker);
                if (event.type === 'session') sessionId = event.sessionId;
                const shown = toRunEvent('chat', event);
                if (shown) record({ ...shown, text: eventText(shown.text) });
            }
            const result = maskRunResult(await handle.result, masker);
            sessionId = result.sessionId ?? sessionId;
            const seconds = Math.round((Date.now() - started) / 1000);
            const cost = result.usage.costUsd ? ` · $${result.usage.costUsd.toFixed(2)}` : '';
            failure = result.ok ? null : (result.error?.message ?? `exit ${result.exitCode}`);
            if (result.ok) {
                status = 'done';
                record({ actor: 'chat', kind: 'done', text: `finished in ${seconds}s${cost}` });
            } else {
                status = result.error?.kind === 'stopped' ? 'stopped' : 'failed';
                record({ actor: 'chat', kind: 'warn', text: `failed after ${seconds}s${cost}` });
            }
            record({ actor: 'chat', kind: 'exit', text: `exit ${result.exitCode}` });
            let text = result.finalText.trim();
            if (!text && failure) {
                text =
                    result.error?.kind === 'timeout'
                        ? `Chat timed out after ${spec.timeoutMin} minutes.`
                        : `Chat failed: ${failure}`;
            }
            store.updateMessage(assistantId, {
                text,
                status,
                error: failure,
                costUsd: result.usage.costUsd,
                inputTokens: result.usage.inputTokens,
                outputTokens: result.usage.outputTokens,
                cacheTokens: result.usage.cacheTokens,
                runner: runner.id,
                model: result.usage.model ?? spec.model,
                sessionId,
                updatedAt: nowIso(),
            });
        } catch (error) {
            const text = masker.text(error instanceof Error ? error.message : String(error));
            logger.error(
                { project: project.project, messageId: assistantId, message: text },
                '[ChatService][Turn] failed'
            );
            failure = text;
            status = 'failed';
            try {
                record({ actor: 'chat', kind: 'warn', text: text.slice(0, 300) });
            } catch {
                /* the database may be closing */
            }
            try {
                store.updateMessage(assistantId, {
                    text: `Chat failed: ${text}`,
                    status,
                    error: text,
                    updatedAt: nowIso(),
                });
            } catch {
                /* leave the placeholder as it was if the database is gone */
            }
        } finally {
            skillSync?.restore();
            try {
                const latest = store.getState(project.project);
                store.saveState({
                    project: project.project,
                    sessionId: sessionId ?? latest?.sessionId ?? null,
                    status: status === 'failed' || status === 'stopped' ? 'failed' : 'idle',
                    runner: runner.id,
                    model: spec.model,
                    error: failure,
                    updatedAt: nowIso(),
                });
            } catch (error) {
                logger.error(
                    {
                        project: project.project,
                        message: masker.text(error instanceof Error ? error.message : String(error)),
                    },
                    '[ChatService][State] save failed'
                );
            }
            active.delete(project.project);
            onChange();
        }
    }

    function get(project: ResolvedProject): ChatView {
        reconcile(project.project);
        return view(project);
    }

    function send(project: ResolvedProject, message: string, options: ChatSendInput = {}): ChatSendResult {
        const text = message.trim();
        if (!text) throw appError('chat/invalid', 'message is empty');
        reconcile(project.project);
        if (active.has(project.project) || store.getState(project.project)?.status === 'running') {
            throw appError('chat/conflict', 'the chat agent is still thinking; wait for it to finish');
        }

        const spec = chatAgentFor(project);
        let runner: RunnerAdapter;
        try {
            runner = registry.runner(spec.runnerId);
        } catch (error) {
            throw appError(
                'chat/invalid',
                error instanceof Error ? error.message : `unknown runner "${spec.runnerId}"`
            );
        }

        const state = store.getState(project.project);
        const messages = store.listMessages(project.project);
        const first = !messages.some((m) => m.role === 'user');
        const sessionId = state?.sessionId ?? null;
        const now = nowIso();
        store.saveState({
            project: project.project,
            sessionId,
            status: 'running',
            runner: spec.runnerId,
            model: spec.model,
            error: null,
            updatedAt: now,
        });
        const userMessage = store.createMessage({
            project: project.project,
            role: 'user',
            text,
            status: 'done',
            author: options.author ?? '',
            authorUserId: options.authorUserId ?? null,
            sessionId,
            createdAt: now,
            updatedAt: now,
        });
        const assistant = store.createMessage({
            project: project.project,
            role: 'assistant',
            text: '',
            status: 'running',
            runner: spec.runnerId,
            model: spec.model,
            sessionId,
            createdAt: now,
            updatedAt: now,
        });
        active.add(project.project);
        onChange();
        void runTurn({
            project,
            runner,
            spec,
            assistantId: assistant.id,
            message: text,
            first,
            resumeSession: sessionId,
        });
        return { message: userMessage, chat: view(project) };
    }

    function reset(project: ResolvedProject): ChatView {
        reconcile(project.project);
        if (active.has(project.project) || store.getState(project.project)?.status === 'running') {
            throw appError('chat/conflict', 'the chat agent is still thinking; wait for it to finish');
        }
        const spec = chatAgentFor(project);
        store.deleteMessages(project.project);
        store.saveState({
            project: project.project,
            sessionId: null,
            status: 'idle',
            runner: spec.runnerId,
            model: spec.model,
            error: null,
            updatedAt: nowIso(),
        });
        onChange();
        return view(project);
    }

    return { get, send, reset };
}
