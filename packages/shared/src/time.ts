/** UTC timestamp to the second, e.g. 2026-12-15T10:04:05+00:00 (same format aroom used). */
export function nowIso(date: Date = new Date()): string {
    return `${date.toISOString().slice(0, 19)}+00:00`;
}

/** Seconds since the epoch for an ISO timestamp, or null if it does not parse. */
export function parseIso(value: string | null | undefined): number | null {
    if (!value) return null;
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : ms / 1000;
}
