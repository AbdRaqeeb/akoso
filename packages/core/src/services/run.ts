/** Run service: run rows, costs, events on disk and running one agent session. */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RunnerEvent, RunResult } from '@akoso/adapter-sdk';
import type { Database } from '@akoso/db';
import { nowIso } from '@akoso/shared';
import { newCostRepository } from '../repositories/cost';
import { newRunRepository } from '../repositories/run';
import { startRun } from '../runner-host';
import type { Repository } from '../types/repository';
import type { AgentSessionInput, RunEvent, RunService } from '../types/run';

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
export async function runAgentSession(db: Database, s: AgentSessionInput): Promise<RunResult> {
    const runs = newRunRepository({ DB: db });
    const costs = newCostRepository({ DB: db });
    const actor = s.role;
    const started = Date.now();
    // A run has several sessions (builder, verifier, fixes): keep counting.
    let count = Number(runs.get(s.run.id)?.data.events_count ?? 0);
    let lastFlush = 0;
    let last = '';
    const write = (e: Omit<RunEvent, 'ts'>) => {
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
            env: {
                AKOSO_PROJECT: s.run.project,
                AKOSO_TASK: s.run.task,
                AKOSO_RUN_ID: String(s.run.id),
                AKOSO_WORKTREE: s.cwd,
                AKOSO_RUN_DIR: s.artifactDir,
                AKOSO_ROLE: s.role,
                AKOSO_AGENT: s.role,
                ...s.env,
            },
            resumeSession: s.resumeSession,
            signal: s.signal,
            project: s.run.project,
            task: s.run.task,
            runId: s.run.id,
        },
        s.host
    );
    for await (const event of handle.events) {
        const shown = toRunEvent(actor, event);
        if (shown) write(shown);
    }
    const result = await handle.result;
    costs.record(s.run, { agent: s.role, runner: s.runner.id, model: s.model, result });
    const seconds = Math.round((Date.now() - started) / 1000);
    const cost = result.usage.costUsd ? ` · $${result.usage.costUsd.toFixed(2)}` : '';
    write({
        actor,
        kind: result.ok ? 'done' : 'warn',
        text: result.ok ? `finished in ${seconds}s${cost}` : `failed after ${seconds}s${cost}`,
    });
    write({ actor, kind: 'exit', text: `exit ${result.exitCode}` });
    runs.update(s.run.id, {
        data: {
            last_event: last,
            events_count: count,
            [`${s.role}_runner`]: s.runner.id,
            [`${s.role}_model`]: s.model ?? '',
            [`${s.role}_session`]: result.sessionId ?? null,
            last_duration_s: seconds,
        },
    });
    return result;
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
