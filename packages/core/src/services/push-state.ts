/** The last push result for a project, stored beside its run folders. */

import { join } from 'node:path';
import type { PushResult } from '@akoso/git';
import { nowIso, readJson, writeJsonAtomic } from '@akoso/shared';

export interface PushState {
    enabled: boolean;
    ok: boolean;
    pushed: boolean;
    remote: string;
    branch: string;
    checked: string;
    error: string | null;
    output?: string;
    local?: string;
    remoteSha?: string;
}

export function pushStatePath(runsRoot: string): string {
    return join(runsRoot, 'push.json');
}

export function readPushState(runsRoot: string | undefined): PushState | undefined {
    if (!runsRoot) return undefined;
    const value = readJson<unknown>(pushStatePath(runsRoot), null);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    return value as PushState;
}

export function recordPushState(
    runsRoot: string | undefined,
    result: PushResult,
    opts: { enabled?: boolean; now?: Date } = {}
): PushState {
    const state: PushState = {
        enabled: opts.enabled ?? true,
        ok: result.ok,
        pushed: result.pushed,
        remote: result.remote,
        branch: result.branch,
        checked: nowIso(opts.now),
        error: result.error ?? null,
    };
    if (result.output) state.output = result.output.slice(-2000);
    if (result.local) state.local = result.local;
    if (result.remoteSha) state.remoteSha = result.remoteSha;
    if (runsRoot) writeJsonAtomic(pushStatePath(runsRoot), state);
    return state;
}
