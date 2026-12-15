/**
 * Markdown checklist plans, parsed exactly like aroom did:
 *
 *   - [ ] **M1.2 Title** — description
 *     - Accept: something observable
 *   - [x] M1.1 Done task — description
 *   - [ ] **M1.3 …** 🔒  or  [blocked]  → blocked
 *   - [ ] ~~M1.4 dropped~~ — reason      → cancelled
 *
 * One deliberate difference from aroom: aroom ignored lines that start with
 * 🔒 or ~~ (the id did not come first). Here they are imported as blocked or
 * cancelled, so the board can show them.
 *
 * A task's body runs until the next checklist line or heading.
 */

import type { SourceTask, SourceTaskState } from '@alakoso/adapter-sdk';

const HEADER = /^\s*[-*]\s*\[(?<state>[ xX])\]\s+(?<rest>.+?)\s*$/;
const HEADING = /^#{1,6}\s/;
const ACCEPT_LINE = /^accept(ance)?\b/i;
const ACCEPT_PREFIX = /^accept(ance)?\s*[:\-–]?\s*/i;

/** Same cleanup as aroom's _clean_title: collapse spaces, trim dashes/colons/dots, drop bold, cap at 140. */
export function cleanTitle(value: string, limit = 140): string {
    let out = value
        .replace(/\s+/g, ' ')
        .replace(/^[ \t\-—:.]+|[ \t\-—:.]+$/g, '')
        .replaceAll('**', '');
    if (out.length > limit) out = `${out.slice(0, limit - 1).trimEnd()}…`;
    return out;
}

export interface ParsedTask extends SourceTask {
    /** 0-based line of the checklist item. */
    line: number;
    raw: string;
}

export function parseMarkdown(text: string, idRegex: string, file = ''): ParsedTask[] {
    const lines = text.split(/\r?\n/);
    if (lines.at(-1) === '') lines.pop();
    const bold = new RegExp(`^\\*\\*(?<id>${idRegex})\\b\\s*(?<title>.*?)\\*\\*(?<desc>.*)$`);
    const plain = new RegExp(`^(?<id>${idRegex})\\b\\s*(?<desc>.*)$`);
    const tasks: ParsedTask[] = [];
    let i = 0;
    while (i < lines.length) {
        const line = lines[i] as string;
        const header = HEADER.exec(line);
        if (!header?.groups) {
            i++;
            continue;
        }
        const rest = (header.groups.rest ?? '').trim();
        // Leading markers (aroom skipped these lines): strip them so the id comes first.
        const leadingLock = rest.startsWith('🔒');
        const leadingStrike = rest.replace(/^🔒\s*/, '').startsWith('~~');
        const subject = rest.replace(/^🔒\s*/, '').replace(/^~~/, '');
        let key = '';
        let title = '';
        let desc = '';
        const b = bold.exec(subject);
        if (b?.groups) {
            key = b.groups.id ?? '';
            title = b.groups.title ?? '';
            desc = b.groups.desc ?? '';
        } else {
            const p = plain.exec(subject);
            if (p?.groups) {
                key = p.groups.id ?? '';
                desc = p.groups.desc ?? '';
                title = desc.split(' — ')[0] ?? '';
            }
        }
        if (!key) {
            i++;
            continue;
        }
        const body: string[] = desc.trim() ? [desc.trim()] : [];
        let j = i + 1;
        while (j < lines.length) {
            const next = lines[j] as string;
            if (HEADER.test(next) || HEADING.test(next)) break;
            body.push(next);
            j++;
        }
        const acceptance: string[] = [];
        for (const raw of body) {
            const cleaned = raw.trim().replace(/^[-*]\s+/, '');
            if (ACCEPT_LINE.test(cleaned)) {
                const value = cleaned.replace(ACCEPT_PREFIX, '').trim();
                if (value) acceptance.push(value);
            }
        }
        const rawText = [line, ...body].join('\n');
        let state: SourceTaskState = header.groups.state?.toLowerCase() === 'x' ? 'done' : 'open';
        if (leadingLock || rawText.includes('🔒') || rawText.toLowerCase().includes('[blocked]')) state = 'blocked';
        if (leadingStrike || rest.includes('~~')) state = 'cancelled';
        if (leadingStrike) title = title.replace(/~~.*$/, '');
        tasks.push({
            key,
            title: cleanTitle(title) || key,
            body: body.join('\n').trim(),
            acceptance,
            state,
            position: tasks.length,
            ref: file ? `${file}:${i + 1}` : undefined,
            line: i,
            raw: rawText,
        });
        i = j > i ? j : i + 1;
    }
    return tasks;
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Tick a task's own checklist line ("- [ ] **KEY …" → "- [x] …"). Never a
 * line that merely mentions the key. Returns the new text, or null if the
 * task was not found open.
 */
export function tickMarkdown(text: string, key: string, suffix = ''): string | null {
    const header = new RegExp(`^\\s*[-*]\\s*\\[ \\]\\s+(?:\\*\\*)?${escapeRegex(key)}(?![\\w.])`);
    const lines = text.split('\n');
    for (let index = 0; index < lines.length; index++) {
        const line = lines[index] as string;
        if (!header.test(line)) continue;
        const cr = line.endsWith('\r') ? '\r' : '';
        const ticked = line.replace('[ ]', '[x]').replace(/\r$/, '') + suffix + cr;
        lines[index] = ticked;
        return lines.join('\n');
    }
    return null;
}
