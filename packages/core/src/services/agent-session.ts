/**
 * Agent session service (T30): stores runner sessions per project + agent +
 * issue, checks freshness against the project's session max age, and runs a
 * session with resume + one fresh retry when a resumed attempt fails.
 */

import { nowIso, parseIso } from '@akoso/shared';
import type {
    AgentSession,
    AgentSessionAttemptOutcome,
    AgentSessionFreshnessInput,
    AgentSessionRepository,
    AgentSessionResolveInput,
    AgentSessionRunInput,
    AgentSessionRunOutcome,
    AgentSessionSaveInput,
    AgentSessionService,
    AgentSessionServiceInput,
} from '../types/agent-session';

const normalizeIssueKey = (issueKey?: string | null): string => (issueKey ?? '').trim();

function stoppedResult(result: AgentSessionAttemptOutcome['result'], signal?: AbortSignal): boolean {
    return Boolean(signal?.aborted) || result.error?.kind === 'stopped';
}

function shouldFallBack(result: AgentSessionAttemptOutcome['result'], signal?: AbortSignal): boolean {
    if (result.ok) return false;
    return !stoppedResult(result, signal);
}

export function newAgentSessionService(input: AgentSessionServiceInput): AgentSessionService {
    const repo: AgentSessionRepository = input.agentSessions;
    const now = input.now ?? (() => Date.now());

    function stamp(atMs?: number): string {
        return nowIso(new Date(atMs ?? now()));
    }

    function get(project: string, agent: string, issueKey?: string | null): AgentSession | undefined {
        return repo.get(project, agent, normalizeIssueKey(issueKey));
    }

    function save(saveInput: AgentSessionSaveInput): AgentSession {
        return repo.save({
            ...saveInput,
            issueKey: normalizeIssueKey(saveInput.issueKey),
            at: saveInput.at ?? stamp(),
        });
    }

    function clear(project: string, agent: string, issueKey?: string | null): boolean {
        return repo.clear(project, agent, normalizeIssueKey(issueKey));
    }

    function markFailed(project: string, agent: string, issueKey?: string | null): AgentSession | undefined {
        return repo.markFailed(project, agent, normalizeIssueKey(issueKey), stamp());
    }

    function clearForAgent(project: string, agent: string): number {
        return repo.clearForAgent(project, agent);
    }

    function clearForProject(project: string): number {
        return repo.clearForProject(project);
    }

    function isFresh(session: AgentSession | undefined | null, opts: AgentSessionFreshnessInput): boolean {
        if (session?.status !== 'usable') return false;
        if (!session.sessionId.trim()) return false;
        if (opts.runner !== undefined && session.runner !== opts.runner) return false;
        if (opts.model !== undefined && (session.model ?? '') !== (opts.model ?? '')) return false;
        const maxAgeMin = Number(opts.maxAgeMin);
        if (!Number.isFinite(maxAgeMin) || maxAgeMin <= 0) return false;
        const updated = parseIso(session.updatedAt);
        const used = parseIso(session.lastUsedAt);
        const lastSeconds = Math.max(updated ?? -Infinity, used ?? -Infinity);
        if (!Number.isFinite(lastSeconds)) return false;
        const nowMs = opts.nowMs ?? now();
        return nowMs - lastSeconds * 1000 <= maxAgeMin * 60_000;
    }

    function resolve(resolveInput: AgentSessionResolveInput): AgentSession | undefined {
        const issueKey = normalizeIssueKey(resolveInput.issueKey);
        const session = repo.get(resolveInput.project, resolveInput.agent, issueKey);
        if (!session) return undefined;
        if (!isFresh(session, resolveInput)) {
            repo.clear(resolveInput.project, resolveInput.agent, issueKey);
            return undefined;
        }
        return repo.touch(session.id, stamp(resolveInput.nowMs)) ?? session;
    }

    async function runWithResume(runInput: AgentSessionRunInput): Promise<AgentSessionRunOutcome> {
        const issueKey = normalizeIssueKey(runInput.issueKey);
        const model = runInput.model ?? '';
        const nowMs = runInput.nowMs ?? now();
        const stored = repo.get(runInput.project, runInput.agent, issueKey);
        const hadStored = Boolean(stored);
        let resumeSession: string | undefined;

        if (runInput.resume && runInput.canResume) {
            if (stored) {
                if (
                    isFresh(stored, {
                        maxAgeMin: runInput.maxAgeMin,
                        nowMs,
                        runner: runInput.runner,
                        model,
                    })
                ) {
                    resumeSession = stored.sessionId;
                    repo.touch(stored.id, stamp(nowMs));
                } else {
                    repo.clear(runInput.project, runInput.agent, issueKey);
                }
            } else if (!hadStored) {
                const fallback = runInput.fallbackSessionId?.trim();
                if (fallback) {
                    const maxAgeMs = Number(runInput.maxAgeMin) * 60_000;
                    const ageMs = runInput.fallbackUpdatedMs === undefined ? 0 : nowMs - runInput.fallbackUpdatedMs;
                    if (Number.isFinite(maxAgeMs) && maxAgeMs > 0 && ageMs <= maxAgeMs) {
                        resumeSession = fallback;
                    }
                }
            }
        }

        const attemptedResumeId = resumeSession;
        let resumedAttempt = Boolean(resumeSession);
        let fellBack = false;
        let attempts = 1;
        let outcome: AgentSessionAttemptOutcome;

        const markFailedNow = () => {
            repo.markFailed(runInput.project, runInput.agent, issueKey, stamp(nowMs));
        };

        try {
            outcome = await runInput.run(resumeSession);
        } catch (error) {
            if (!resumedAttempt || runInput.signal?.aborted) throw error;
            markFailedNow();
            fellBack = true;
            resumedAttempt = false;
            attempts++;
            outcome = await runInput.run(undefined);
        }

        if (resumedAttempt && shouldFallBack(outcome.result, runInput.signal)) {
            markFailedNow();
            fellBack = true;
            resumedAttempt = false;
            attempts++;
            outcome = await runInput.run(undefined);
        }

        const result = outcome.result;
        let saved: AgentSession | undefined;
        let sessionId: string | undefined;
        if (result.ok) {
            const reported = result.sessionId?.trim();
            const observed = outcome.observedSessionId?.trim();
            let candidate = reported || observed;
            if (fellBack && !reported && candidate && candidate === attemptedResumeId) candidate = undefined;
            if (!candidate && !fellBack && attemptedResumeId) candidate = attemptedResumeId;
            if (candidate) {
                saved = repo.save({
                    project: runInput.project,
                    agent: runInput.agent,
                    issueKey,
                    runner: runInput.runner,
                    model,
                    sessionId: candidate,
                    at: stamp(nowMs),
                });
                sessionId = candidate;
            }
        } else if (!stoppedResult(result, runInput.signal)) {
            markFailedNow();
        }

        return {
            result,
            sessionId,
            saved,
            resumed: Boolean(attemptedResumeId),
            fellBack,
            attempts,
        };
    }

    return {
        get,
        save,
        clear,
        markFailed,
        clearForAgent,
        clearForProject,
        isFresh,
        resolve,
        runWithResume,
    };
}
