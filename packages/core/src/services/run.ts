/** Run service: run rows, costs, events on disk and running one agent session. */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RunnerEvent, RunResult } from '@akoso/adapter-sdk';
import type { Database } from '@akoso/db';
import { nowIso } from '@akoso/shared';
import { newAgentSessionRepository } from '../repositories/agent-session';
import { newCostRepository } from '../repositories/cost';
import { newRunRepository } from '../repositories/run';
import { startRun } from '../runner-host';
import type { Repository } from '../types/repository';
import type { AgentSessionInput, RunEvent, RunService } from '../types/run';
import type { SecretMasker } from '../types/secret';
import { newAgentTools } from './agent-tools';
import { resolveMcpServers } from './mcp';
import { newSecretMasker, newSecretServiceFromDb } from './secret';
import { withAgentSkills } from './skills';

/** One line of event text: whitespace collapsed, at most 300 characters. */
export function eventText(text: string): string {
    const flat = text.split(/\s+/).filter(Boolean).join(' ');
    return flat.length > 300 ? `${flat.slice(0, 299)}…` : flat;
}

/** How a runner event shows in the run's event stream. Thinking and usage are not shown. */
export function toRunEvent(actor: string, event: RunnerEvent): Omit<RunEvent, 'ts'> | undefined {
    switch (event.type) {
        case 'session':
            return { actor, kind: 'start', text: `session ${event.sessionId.slice(0, 8)}` };
        case 'text':
            return event.text.trim() ? { actor, kind: 'say', text: event.text } : undefined;
        case 'tool_call':
            return { actor, kind: 'tool', text: event.summary, detail: { tool: event.name, input: event.input } };
        case 'tool_result':
            return event.isError ? { actor, kind: 'warn', text: `tool error: ${event.summary}` } : undefined;
        case 'error':
            return { actor, kind: 'warn', text: `${event.kind}: ${event.message}` };
        case 'log':
            return event.text.trim() ? { actor, kind: 'log', text: event.text } : undefined;
        default:
            return undefined;
    }
}

/** Mask every secret value inside a runner event before it is stored, streamed or logged. */
export function maskRunnerEvent(event: RunnerEvent, masker: SecretMasker): RunnerEvent {
    if (masker.isEmpty) return event;
    switch (event.type) {
        case 'text':
        case 'thinking':
        case 'log':
            return { ...event, text: masker.text(event.text) };
        case 'tool_call':
            return {
                ...event,
                summary: masker.text(event.summary),
                ...(event.input !== undefined ? { input: masker.data(event.input) } : {}),
            };
        case 'tool_result':
            return { ...event, summary: masker.text(event.summary) };
        case 'ask':
            return { ...event, question: masker.text(event.question) };
        case 'error':
            return { ...event, message: masker.text(event.message) };
        default:
            return event;
    }
}

/** Mask secret values in a runner result (final answer and error message). */
export function maskRunResult(result: RunResult, masker: SecretMasker): RunResult {
    if (masker.isEmpty) return result;
    return {
        ...result,
        finalText: masker.text(result.finalText),
        ...(result.error ? { error: { ...result.error, message: masker.text(result.error.message) } } : {}),
    };
}

/** Append one event to a run's events.ndjson. */
export function appendEvent(artifactDir: string, event: Omit<RunEvent, 'ts'> & { ts?: string }): RunEvent {
    const full: RunEvent = {
        ts: event.ts ?? nowIso(),
        actor: event.actor,
        kind: event.kind,
        text: eventText(event.text),
    };
    if (event.detail !== undefined) full.detail = event.detail;
    mkdirSync(artifactDir, { recursive: true });
    appendFileSync(join(artifactDir, 'events.ndjson'), `${JSON.stringify(full)}\n`);
    return full;
}

/** Read a run's events, skipping torn or foreign lines. `after` skips that many first. */
export function readEvents(artifactDir: string, after = 0): RunEvent[] {
    const file = join(artifactDir, 'events.ndjson');
    if (!existsSync(file)) return [];
    const out: RunEvent[] = [];
    const lines = readFileSync(file, 'utf8').split('\n');
    for (const line of lines.slice(after)) {
        if (!line.trim()) continue;
        try {
            out.push(JSON.parse(line) as RunEvent);
        } catch {
            /* a line still being written */
        }
    }
    return out;
}

/**
 * Run one agent session for a run: stream its events to events.ndjson, keep
 * the run's last event fresh for the dashboard, and record the cost.
 */
async function runAgentSessionBody(db: Database, s: AgentSessionInput): Promise<RunResult> {
    const runs = newRunRepository({ DB: db });
    const costs = newCostRepository({ DB: db });
    const secretValues = await newSecretServiceFromDb({ DB: db }).resolveValues(s.run.project);
    const masker = newSecretMasker(secretValues);
    const mcp = resolveMcpServers(s.mcp, secretValues, { project: s.run.project, agent: s.agent });
    const actor = s.role;
    const started = Date.now();
    // A run has several sessions (builder, verifier, fixes): keep counting.
    let count = Number(runs.get(s.run.id)?.data.events_count ?? 0);
    let lastFlush = 0;
    let last = '';
    const write = (raw: Omit<RunEvent, 'ts'>) => {
        const e = masker.isEmpty
            ? raw
            : {
                  ...raw,
                  text: masker.text(raw.text),
                  ...(raw.detail !== undefined ? { detail: masker.data(raw.detail) } : {}),
              };
        const event = appendEvent(s.artifactDir, e);
        count++;
        last = `${actor}: ${event.text}`.slice(0, 300);
        s.onEvent?.(event);
        // Keep the run row's summary fresh without a write per line.
        if (Date.now() - lastFlush > 2000) {
            lastFlush = Date.now();
            runs.update(s.run.id, { data: { last_event: last, last_event_at: event.ts, events_count: count } });
        }
    };
    write({ actor, kind: 'start', text: `${s.runner.id}${s.model ? ` · ${s.model}` : ''}` });
    // Project secrets are injected first so explicit session env and internal
    // AKOSO_* variables always win (AKOSO_* secret names are rejected anyway).
    const env = {
        ...secretValues,
        AKOSO_PROJECT: s.run.project,
        AKOSO_TASK: s.run.task,
        AKOSO_RUN_ID: String(s.run.id),
        AKOSO_WORKTREE: s.cwd,
        AKOSO_RUN_DIR: s.artifactDir,
        AKOSO_ROLE: s.role,
        AKOSO_AGENT: s.agent ?? s.role,
        ...s.env,
    };
    const handle = startRun(
        s.runner,
        {
            role: s.role,
            prompt: s.prompt,
            cwd: s.cwd,
            artifactDir: s.artifactDir,
            extraDirs: s.extraDirs ?? [],
            model: s.model,
            timeoutMs: s.timeoutMs,
            env,
            ...(Object.keys(mcp).length ? { mcp } : {}),
            resumeSession: s.resumeSession,
            signal: s.signal,
            project: s.run.project,
            task: s.run.task,
            runId: s.run.id,
        },
        {
            ...s.host,
            mask: (text) => masker.text(text),
            maskValue: (value) => masker.data(value),
        }
    );
    // `akoso agent ask` (or an adapters ask event) puts the run in state
    // `waiting` from inside the agent; stop the agent process cleanly.
    let stoppedForWait = false;
    const stopForWait = () => {
        if (stoppedForWait) return;
        if (runs.get(s.run.id)?.state !== 'waiting') return;
        stoppedForWait = true;
        handle.stop();
    };
    const watcher = setInterval(stopForWait, 100);
    try {
        for await (const rawEvent of handle.events) {
            const event = maskRunnerEvent(rawEvent, masker);
            if (event.type === 'session') {
                const current = runs.get(s.run.id);
                const primary =
                    s.role === 'builder' || !current?.data.session_id ? event.sessionId : current.data.session_id;
                runs.update(s.run.id, {
                    data: { session_id: primary, [`${s.role}_session`]: event.sessionId },
                });
            } else if (event.type === 'ask') {
                newAgentTools({ DB: db, env }).ask(event.question);
                stopForWait();
                handle.stop();
            }
            const shown = toRunEvent(actor, event);
            if (shown) write(shown);
            if (runs.get(s.run.id)?.state === 'waiting') {
                stoppedForWait = true;
                handle.stop();
            }
        }
        const result = maskRunResult(await handle.result, masker);
        costs.record(s.run, { agent: s.agent ?? s.role, runner: s.runner.id, model: s.model, result });
        const seconds = Math.round((Date.now() - started) / 1000);
        const cost = result.usage.costUsd ? ` · $${result.usage.costUsd.toFixed(2)}` : '';
        const latest = runs.get(s.run.id);
        const waiting = latest?.state === 'waiting';
        if (waiting) {
            write({ actor, kind: 'log', text: 'waiting for a reply' });
        } else {
            write({
                actor,
                kind: result.ok ? 'done' : 'warn',
                text: result.ok ? `finished in ${seconds}s${cost}` : `failed after ${seconds}s${cost}`,
            });
        }
        write({ actor, kind: 'exit', text: `exit ${result.exitCode}` });
        const previousSession =
            typeof latest?.data[`${s.role}_session`] === 'string' && latest.data[`${s.role}_session`]
                ? (latest.data[`${s.role}_session`] as string)
                : typeof latest?.data.session_id === 'string' && latest.data.session_id
                  ? latest.data.session_id
                  : null;
        const sessionId = result.sessionId ?? s.resumeSession ?? previousSession;
        const primarySession =
            s.role === 'builder' || !latest?.data.session_id ? sessionId : (latest.data.session_id as string);
        runs.update(s.run.id, {
            data: {
                last_event: last,
                events_count: count,
                [`${s.role}_runner`]: s.runner.id,
                [`${s.role}_model`]: s.model ?? '',
                [`${s.role}_session`]: sessionId,
                ...(primarySession ? { session_id: primarySession } : {}),
                last_duration_s: seconds,
            },
        });
        // Store the session per agent + issue (T30) so later wakes, replies
        // and fix rounds can resume it. A paused wait is a usable session;
        // a stopped process is not a failed session.
        const sessionRepo = newAgentSessionRepository({ DB: db });
        const sessionAgent = s.agent?.trim() || s.role;
        const sessionIssue = (s.run.task ?? '').trim();
        if (waiting || result.ok) {
            if (sessionId?.trim()) {
                sessionRepo.save({
                    project: s.run.project,
                    agent: sessionAgent,
                    issueKey: sessionIssue,
                    runner: s.runner.id,
                    model: s.model ?? '',
                    sessionId: sessionId.trim(),
                });
            }
        } else if (result.error?.kind !== 'stopped') {
            sessionRepo.markFailed(s.run.project, sessionAgent, sessionIssue);
        }
        return result;
    } finally {
        clearInterval(watcher);
    }
}

/**
 * Run one agent session with the agent's skills temporarily synced into its
 * working directory (when the runner declares a skillsDir). The worktree is
 * restored afterwards, even when the session fails.
 */
export async function runAgentSession(db: Database, s: AgentSessionInput): Promise<RunResult> {
    return withAgentSkills(
        {
            cwd: s.cwd,
            agent: { name: s.agent ?? s.role, skills: s.skills ?? [] },
            projectPath: s.projectPath,
            runner: s.runner,
        },
        () => runAgentSessionBody(db, s)
    );
}

export function newRunService(repo: Repository): RunService {
    const runs = repo.run;
    const costs = repo.cost;
    return {
        ...runs,
        recordCost: costs.record,
        appendEvent,
        readEvents,
        eventText,
        toRunEvent,
        runAgentSession,
    };
}
