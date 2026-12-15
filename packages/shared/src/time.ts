/** UTC timestamp to the second, e.g. 2026-12-15T10:04:05+00:00 (same format aroom used). */
export function nowIso(date: Date = new Date()): string {
    return `${date.toISOString().slice(0, 19)}+00:00`;
}
