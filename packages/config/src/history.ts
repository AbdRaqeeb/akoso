/**
 * Config write history contract and unified diff helper.
 *
 * Config writers stay free of database access: they accept a `ConfigHistorySink`
 * in their write options and hand it the full before/after text of every file
 * they write. Core supplies a database-backed sink.
 */

export type ConfigWriteTarget = 'config' | 'agent' | 'settings';

export interface ConfigWriteChange {
    /** Absolute repository path for project config/agent writes. */
    repo?: string | null;
    /** Known project name; the sink resolves it from `repo` when omitted. */
    project?: string | null;
    target: ConfigWriteTarget;
    /** Repo-relative path (`.akoso/config.json`, `.akoso/agents/x.md`) or `settings.json`. */
    path: string;
    snapshot: string;
    previous: string | null;
    diff: string;
    actor?: string | null;
    action?: string;
    message?: string;
}

export interface ConfigHistorySink {
    record(change: ConfigWriteChange): unknown;
}

export interface ConfigWriteOptions {
    history?: ConfigHistorySink;
    /** Who made the change: a user's name/email, 'cli', 'system' or an agent name. */
    actor?: string | null;
    /** Project name when the caller knows it (init before registration). */
    project?: string | null;
    action?: string;
    message?: string;
}

/** Hand one write to the configured sink, computing the unified diff here. */
export function recordConfigChange(
    options: ConfigWriteOptions | undefined,
    change: Omit<ConfigWriteChange, 'diff' | 'actor' | 'project' | 'action' | 'message'>
): void {
    if (!options?.history) return;
    options.history.record({
        ...change,
        diff: unifiedDiff(change.previous, change.snapshot, change.path),
        actor: options.actor ?? null,
        ...(options.project !== undefined ? { project: options.project } : {}),
        ...(options.action !== undefined ? { action: options.action } : {}),
        ...(options.message !== undefined ? { message: options.message } : {}),
    });
}

function splitLines(text: string): string[] {
    if (!text) return [];
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    if (lines.at(-1) === '') lines.pop();
    return lines;
}

type EditOp = { kind: 'equal' | 'delete' | 'insert'; line: string };

function diffOps(a: string[], b: string[]): EditOp[] {
    const n = a.length;
    const m = b.length;
    // Dynamic programming LCS table. Config files are small, so the simple
    // exact diff is clearer (and avoids a dependency) compared with Myers.
    const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
        const row = dp[i] as Uint32Array;
        const nextRow = dp[i + 1] as Uint32Array;
        for (let j = m - 1; j >= 0; j--) {
            row[j] = a[i] === b[j] ? 1 + (nextRow[j + 1] ?? 0) : Math.max(nextRow[j] ?? 0, row[j + 1] ?? 0);
        }
    }
    const ops: EditOp[] = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
        const row = dp[i] as Uint32Array;
        const nextRow = dp[i + 1] as Uint32Array;
        if (a[i] === b[j]) {
            ops.push({ kind: 'equal', line: a[i] as string });
            i++;
            j++;
        } else if ((nextRow[j] ?? 0) >= (row[j + 1] ?? 0)) {
            ops.push({ kind: 'delete', line: a[i] as string });
            i++;
        } else {
            ops.push({ kind: 'insert', line: b[j] as string });
            j++;
        }
    }
    while (i < n) ops.push({ kind: 'delete', line: a[i++] as string });
    while (j < m) ops.push({ kind: 'insert', line: b[j++] as string });
    return ops;
}

/**
 * A compact unified diff with 3 lines of context. Returns '' when the texts
 * are identical. Headers use `a/<path>` and `b/<path>` (or `/dev/null` for a
 * newly created file).
 */
export function unifiedDiff(before: string | null | undefined, after: string, path = 'file'): string {
    const a = splitLines(before ?? '');
    const b = splitLines(after);
    if (a.length === b.length && a.every((line, index) => line === b[index])) return '';
    const ops = diffOps(a, b);

    const oldAt: number[] = [];
    const newAt: number[] = [];
    let oldLine = 0;
    let newLine = 0;
    for (const op of ops) {
        oldAt.push(oldLine);
        newAt.push(newLine);
        if (op.kind !== 'insert') oldLine++;
        if (op.kind !== 'delete') newLine++;
    }

    const context = 3;
    const changedIndexes: number[] = [];
    for (let index = 0; index < ops.length; index++) {
        if (ops[index]?.kind !== 'equal') changedIndexes.push(index);
    }
    const ranges: Array<[number, number]> = [];
    for (const index of changedIndexes) {
        const start = Math.max(0, index - context);
        const end = Math.min(ops.length, index + 1 + context);
        const last = ranges.at(-1);
        if (last && start <= last[1] + 1) last[1] = Math.max(last[1], end);
        else ranges.push([start, end]);
    }

    const out = [`--- ${before === null || before === undefined ? '/dev/null' : `a/${path}`}`, `+++ b/${path}`];
    for (const [start, end] of ranges) {
        const slice = ops.slice(start, end);
        const oldCount = slice.filter((op) => op.kind !== 'insert').length;
        const newCount = slice.filter((op) => op.kind !== 'delete').length;
        const oldStart = oldAt[start] ?? 0;
        const newStart = newAt[start] ?? 0;
        const fromOld = oldCount === 0 ? oldStart : oldStart + 1;
        const fromNew = newCount === 0 ? newStart : newStart + 1;
        out.push(`@@ -${fromOld},${oldCount} +${fromNew},${newCount} @@`);
        for (const op of slice) {
            const prefix = op.kind === 'equal' ? ' ' : op.kind === 'delete' ? '-' : '+';
            out.push(`${prefix}${op.line}`);
        }
    }
    return `${out.join('\n')}\n`;
}
