/**
 * Discover Claude Code sessions running outside Akoso, ported from aroom's
 * sessions.py. Read-only: `claude agents --json` tells us which are live and
 * Claude's JSONL transcript is read incrementally for tokens and recent events.
 * We never attach to, signal, or control another process.
 */

import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ExternalSession, ExternalSessionDetail, ExternalSessionEvent, RunnerSessions } from '@akoso/adapter-sdk';
import { dataDir, run } from '@akoso/shared';

type Json = Record<string, unknown>;

const MAX_EVENTS = 120;
const AGENTS_TTL_MS = 15_000;
const AGENTS_TIMEOUT_MS = 15_000;

const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const int = (v: unknown): number => {
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? Math.trunc(n) : 0;
};

export interface ClaudeSessionsOptions {
    /** Override the user home folder (tests). Defaults to HOME/USERPROFILE. */
    home?: string;
    /** Override the clock used for cache expiry (tests). */
    now?: () => number;
    /** Command for `claude agents --json`; default `claude` on PATH. */
    bin?: string | string[];
}

interface ParseState {
    offset: number;
    size: number;
    mtime: number;
    tokensIn: number;
    tokensOut: number;
    cacheRead: number;
    model: string;
    cwd: string;
    branch: string;
    lastText: string;
    lastTool: string;
    started: string | null;
    updated: string | null;
    events: ExternalSessionEvent[];
    file: string;
}

interface AgentsCache {
    at: number;
    data: Json[];
}

function homeOf(options: ClaudeSessionsOptions): string {
    return options.home ?? process.env.HOME ?? process.env.USERPROFILE ?? homedir();
}

function isoFromMs(ms: number): string {
    return `${new Date(ms).toISOString().slice(0, 19)}Z`;
}

function iso(value: unknown): string | null {
    if (typeof value === 'number' && Number.isFinite(value)) return isoFromMs(value);
    if (typeof value === 'string' && value.trim()) return value;
    return null;
}

function safeId(id: string): boolean {
    return Boolean(id) && id !== '.' && id !== '..' && !/[\\/]/.test(id);
}

function emptyState(file: string): ParseState {
    return {
        offset: 0,
        size: 0,
        mtime: 0,
        tokensIn: 0,
        tokensOut: 0,
        cacheRead: 0,
        model: '',
        cwd: '',
        branch: '',
        lastText: '',
        lastTool: '',
        started: null,
        updated: null,
        events: [],
        file,
    };
}

function sessionFile(home: string, sessionId: string): string | null {
    if (!safeId(sessionId)) return null;
    const projects = join(home, '.claude', 'projects');
    let dirs: string[];
    try {
        dirs = readdirSync(projects, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => join(projects, entry.name));
    } catch {
        return null;
    }
    let best: string | null = null;
    let bestMtime = -Infinity;
    for (const dir of dirs) {
        const file = join(dir, `${sessionId}.jsonl`);
        if (!existsSync(file)) continue;
        try {
            const mtime = statSync(file).mtimeMs;
            if (mtime > bestMtime) {
                best = file;
                bestMtime = mtime;
            }
        } catch {
            // vanished between readdir and stat
        }
    }
    return best;
}

function normalizePath(path: string): string {
    const slash = path.replace(/\\/g, '/').replace(/\/+$/, '');
    return process.platform === 'win32' ? slash.toLowerCase() : slash;
}

function isInside(path: string, root: string): boolean {
    const here = normalizePath(path);
    const base = normalizePath(root);
    return here === base || here.startsWith(`${base}/`);
}

function managedRoots(home: string): string[] {
    return [join(dataDir(), 'worktrees'), join(home, '.local', 'share', 'agent-room', 'worktrees')];
}

function isManaged(cwd: string, home: string): boolean {
    if (!cwd) return false;
    const normalized = cwd.replace(/\\/g, '/');
    if (normalized.includes('/agent-room/worktrees/') || normalized.includes('/akoso/worktrees/')) return true;
    for (const root of managedRoots(home)) {
        if (isInside(cwd, root)) return true;
    }
    return false;
}

function toolSummary(name: string, data: Json): string {
    const lower = name.toLowerCase();
    if (lower === 'bash' || lower === 'shell') {
        return `Bash ${str(data.command) || str(data.cmd)}`.slice(0, 300);
    }
    if (lower === 'edit' || lower === 'write' || lower === 'read' || lower === 'multiedit') {
        return `${name} ${str(data.file_path) || str(data.path)}`.slice(0, 300);
    }
    if (lower === 'grep' || lower === 'glob') {
        return `${name} ${str(data.pattern)}`.slice(0, 300);
    }
    return name || 'tool';
}

function pushEvent(state: ParseState, ts: unknown, role: string, text: string): void {
    state.events.push({
        ts: typeof ts === 'string' ? ts : (iso(ts) ?? ''),
        role,
        text: text.slice(0, 400),
    });
    if (state.events.length > MAX_EVENTS) state.events.splice(0, state.events.length - MAX_EVENTS);
}

function applyLine(state: ParseState, line: string): void {
    let raw: Json;
    try {
        raw = obj(JSON.parse(line));
    } catch {
        return;
    }
    const ts = raw.timestamp;
    if (ts) {
        const stamp = iso(ts);
        if (stamp) {
            if (!state.started || stamp < state.started) state.started = stamp;
            state.updated = stamp;
        }
    }
    if (str(raw.cwd)) state.cwd = str(raw.cwd);
    if (str(raw.gitBranch)) state.branch = str(raw.gitBranch);
    const kind = raw.type;
    const message = obj(raw.message);
    if (kind === 'assistant') {
        if (str(message.model)) state.model = str(message.model);
        const usage = obj(message.usage);
        state.tokensIn +=
            int(usage.input_tokens) + int(usage.cache_creation_input_tokens) + int(usage.cache_read_input_tokens);
        state.tokensOut += int(usage.output_tokens);
        state.cacheRead += int(usage.cache_read_input_tokens);
        for (const item of arr(message.content)) {
            const block = obj(item);
            if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
                const text = block.text.split(/\s+/).filter(Boolean).join(' ');
                state.lastText = text.slice(0, 400);
                pushEvent(state, ts, 'assistant', text);
            } else if (block.type === 'tool_use') {
                const tool = str(block.name) || 'tool';
                const summary = toolSummary(tool, obj(block.input));
                state.lastTool = summary;
                pushEvent(state, ts, 'tool', summary);
            }
        }
    } else if (kind === 'user') {
        const content = message.content;
        let text = '';
        if (typeof content === 'string') {
            text = content;
        } else if (Array.isArray(content)) {
            for (const item of content) {
                const block = obj(item);
                if (block.type === 'text') text += str(block.text);
            }
        }
        if (text.trim()) pushEvent(state, ts, 'user', text.split(/\s+/).filter(Boolean).join(' '));
    }
}

export function createClaudeSessions(options: ClaudeSessionsOptions = {}): RunnerSessions {
    const cache = new Map<string, ParseState>();
    const agentsCache: AgentsCache = { at: 0, data: [] };
    const now = options.now ?? (() => Date.now());

    function parseTranscript(path: string): ParseState {
        let stat: ReturnType<typeof statSync>;
        try {
            stat = statSync(path);
        } catch {
            return emptyState(path);
        }
        const prior = cache.get(path);
        if (prior && prior.size === stat.size && prior.mtime === stat.mtimeMs) return prior;
        const state = !prior || stat.size < prior.offset ? emptyState(path) : prior;
        let fd: number;
        try {
            fd = openSync(path, 'r');
        } catch {
            return state;
        }
        let chunk: Buffer;
        try {
            const length = stat.size - state.offset;
            if (length <= 0) {
                state.size = stat.size;
                state.mtime = stat.mtimeMs;
                cache.set(path, state);
                return state;
            }
            chunk = Buffer.alloc(length);
            readSync(fd, chunk, 0, length, state.offset);
        } catch {
            return state;
        } finally {
            closeSync(fd);
        }
        const end = chunk.lastIndexOf(0x0a);
        if (end === -1) return state;
        let offset = state.offset;
        let start = 0;
        for (let i = 0; i <= end; i++) {
            if (chunk[i] !== 0x0a) continue;
            const raw = chunk.subarray(start, i);
            start = i + 1;
            offset += raw.length + 1;
            if (raw.length === 0) continue;
            applyLine(state, raw.toString('utf8'));
        }
        state.offset = offset;
        state.size = stat.size;
        state.mtime = stat.mtimeMs;
        cache.set(path, state);
        return state;
    }

    async function claudeAgents(): Promise<Json[]> {
        const current = now();
        if (agentsCache.at && current - agentsCache.at < AGENTS_TTL_MS) return agentsCache.data;
        const base = Array.isArray(options.bin) ? options.bin : [options.bin ?? 'claude'];
        const result = await run([...base, 'agents', '--json'], { timeoutMs: AGENTS_TIMEOUT_MS });
        let data: Json[] = [];
        if (result.code === 0) {
            try {
                const parsed = JSON.parse(result.stdout || '[]');
                if (Array.isArray(parsed)) data = parsed.map((item) => obj(item));
            } catch {
                data = [];
            }
        }
        agentsCache.at = current;
        agentsCache.data = data;
        return data;
    }

    function summarize(agent: Json): ExternalSession {
        const home = homeOf(options);
        const sessionId = str(agent.sessionId);
        const path = sessionFile(home, sessionId);
        const state = path ? parseTranscript(path) : emptyState('');
        const started = iso(agent.startedAt) ?? state.started;
        let updated = state.updated;
        if (path) {
            try {
                const mtime = statSync(path).mtimeMs;
                const mtimeIso = isoFromMs(mtime);
                const updatedMs = updated ? Date.parse(updated) : Number.NaN;
                if (!updated || Number.isNaN(updatedMs) || mtime > updatedMs) updated = mtimeIso;
            } catch {
                // transcript vanished
            }
        }
        const status = str(agent.status) || 'idle';
        return {
            id: sessionId,
            name: str(agent.name) || sessionId.slice(0, 8),
            pid: typeof agent.pid === 'number' && Number.isFinite(agent.pid) ? agent.pid : null,
            kind: str(agent.kind) || 'interactive',
            status,
            busy: status === 'busy',
            live: status === 'busy' || status === 'idle',
            cwd: str(agent.cwd) || state.cwd,
            branch: state.branch,
            model: state.model,
            started,
            updated,
            tokensIn: state.tokensIn,
            tokensOut: state.tokensOut,
            cacheRead: state.cacheRead,
            lastText: state.lastText,
            lastTool: state.lastTool,
            file: path ?? '',
        };
    }

    async function list(): Promise<ExternalSession[]> {
        const home = homeOf(options);
        const out: ExternalSession[] = [];
        for (const agent of await claudeAgents()) {
            const cwd = str(agent.cwd);
            if (isManaged(cwd, home)) continue;
            out.push(summarize(agent));
        }
        out.sort((a, b) => {
            if (a.live !== b.live) return a.live ? -1 : 1;
            return String(a.updated ?? '').localeCompare(String(b.updated ?? ''));
        });
        return out;
    }

    async function detail(id: string): Promise<ExternalSessionDetail | null> {
        if (!safeId(id)) return null;
        const home = homeOf(options);
        let agent: Json | undefined = (await claudeAgents()).find((item) => str(item.sessionId) === id);
        if (!agent) {
            const path = sessionFile(home, id);
            if (!path) return null;
            const state = parseTranscript(path);
            agent = {
                sessionId: id,
                cwd: state.cwd,
                status: 'ended',
                name: id.slice(0, 8),
                startedAt: state.started,
            };
        }
        const cwd = str(agent.cwd) || '';
        if (isManaged(cwd, home)) return null;
        const summary = summarize(agent);
        const path = summary.file ? summary.file : '';
        const state = path ? parseTranscript(path) : emptyState('');
        return { ...summary, events: state.events.slice(-MAX_EVENTS) };
    }

    return { list, detail };
}
