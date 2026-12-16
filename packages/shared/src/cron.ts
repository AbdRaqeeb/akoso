/**
 * A small 5-field cron parser (minute hour day-of-month month day-of-week).
 *
 * Numeric fields only, evaluated in UTC:
 * - minute 0-59, hour 0-23, day-of-month 1-31, month 1-12, day-of-week 0-7
 *   (both 0 and 7 mean Sunday).
 * - Each field is `*`, a number, a range `a-b`, a list `a,b,c`, and any of
 *   those with a step `/n` (`* /n` without the space, `a-b/n`, `a/n` means
 *   `a-max/n`).
 * - Standard day rule: if either day field is restricted (does not start with
 *   `*`), a day matches when day-of-month or day-of-week matches; when one is
 *   `*` both conditions apply (the wildcard simply matches true).
 */

import { appError } from './errors';

export interface CronFields {
    minute: number[];
    hour: number[];
    dayOfMonth: number[];
    month: number[];
    dayOfWeek: number[];
}

export interface ParsedCron extends CronFields {
    expression: string;
    /** Normalized source fields. */
    fields: CronFields;
    /** True when the day-of-month/day-of-week field starts with `*`. */
    dayOfMonthStar: boolean;
    dayOfWeekStar: boolean;
    /** True when the UTC minute of `date` matches every field. */
    matches(date: Date | number): boolean;
}

export interface CronFieldSpec {
    name: string;
    min: number;
    max: number;
    /** Map values after range checking (day-of-week maps 7 to 0). */
    normalize?: (value: number) => number;
}

const ISO_DATE = (date: Date | number): Date => (date instanceof Date ? date : new Date(date));

function invalid(message: string): never {
    throw appError('cron/invalid', `invalid cron: ${message}`);
}

function parseInteger(text: string, field: CronFieldSpec, label: string): number {
    if (!/^\d+$/.test(text)) invalid(`${field.name} field has invalid ${label} "${text}"`);
    const value = Number(text);
    if (!Number.isSafeInteger(value)) invalid(`${field.name} field ${label} "${text}" is not a number`);
    return value;
}

function parseField(raw: string, spec: CronFieldSpec): number[] {
    if (raw.length === 0) invalid(`${spec.name} field is empty`);
    const values = new Set<number>();
    for (const item of raw.split(',')) {
        if (!item) invalid(`${spec.name} field has an empty list item in "${raw}"`);
        const match = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(item);
        if (!match) invalid(`${spec.name} field has invalid value "${item}"`);
        const [, startText, endText, stepText] = match;
        if (startText === undefined) invalid(`${spec.name} field has invalid value "${item}"`);

        let step = 1;
        if (stepText !== undefined) {
            step = parseInteger(stepText, spec, 'step');
            if (step <= 0) invalid(`${spec.name} field step in "${item}" must be a positive number`);
        }

        const start = startText === '*' ? spec.min : parseInteger(startText, spec, 'value');
        let end: number;
        if (startText === '*') {
            if (endText !== undefined) invalid(`${spec.name} field cannot use a range with * ("${item}")`);
            end = spec.max;
        } else if (endText !== undefined) {
            end = parseInteger(endText, spec, 'range end');
            if (end < start) invalid(`${spec.name} field range "${item}" is backwards`);
        } else if (stepText !== undefined) {
            // `a/n` runs from a to the field maximum, matching Vixie cron.
            end = spec.max;
        } else {
            end = start;
        }
        if (start < spec.min || start > spec.max) {
            invalid(`${spec.name} field value ${start} is out of range ${spec.min}-${spec.max}`);
        }
        if (end < spec.min || end > spec.max) {
            invalid(`${spec.name} field value ${end} is out of range ${spec.min}-${spec.max}`);
        }
        for (let value = start; value <= end; value += step) {
            values.add(spec.normalize ? spec.normalize(value) : value);
        }
    }
    return [...values].sort((a, b) => a - b);
}

function has(field: readonly number[], value: number): boolean {
    return field.includes(value);
}

function matchDate(
    parsed: Pick<
        ParsedCron,
        'minute' | 'hour' | 'dayOfMonth' | 'month' | 'dayOfWeek' | 'dayOfMonthStar' | 'dayOfWeekStar'
    >,
    date: Date
): boolean {
    if (!has(parsed.minute, date.getUTCMinutes())) return false;
    if (!has(parsed.hour, date.getUTCHours())) return false;
    if (!has(parsed.month, date.getUTCMonth() + 1)) return false;
    const dom = has(parsed.dayOfMonth, date.getUTCDate());
    const dow = has(parsed.dayOfWeek, date.getUTCDay());
    if (parsed.dayOfMonthStar || parsed.dayOfWeekStar) return dom && dow;
    return dom || dow;
}

const MINUTE: CronFieldSpec = { name: 'minute', min: 0, max: 59 };
const HOUR: CronFieldSpec = { name: 'hour', min: 0, max: 23 };
const DAY_OF_MONTH: CronFieldSpec = { name: 'day-of-month', min: 1, max: 31 };
const MONTH: CronFieldSpec = { name: 'month', min: 1, max: 12 };
const DAY_OF_WEEK: CronFieldSpec = {
    name: 'day-of-week',
    min: 0,
    max: 7,
    normalize: (value) => (value === 7 ? 0 : value),
};

/** Parse and validate a 5-field UTC cron expression. Throws `cron/invalid`. */
export function parseCron(expression: string): ParsedCron {
    if (typeof expression !== 'string') invalid('expression must be a string');
    const trimmed = expression.trim();
    if (!trimmed) invalid('expression is empty');
    const parts = trimmed.split(/\s+/);
    if (parts.length !== 5) {
        invalid(`expected 5 fields (minute hour day-of-month month day-of-week), got ${parts.length}`);
    }
    const [minuteRaw, hourRaw, domRaw, monthRaw, dowRaw] = parts as [string, string, string, string, string];
    const fields: CronFields = {
        minute: parseField(minuteRaw, MINUTE),
        hour: parseField(hourRaw, HOUR),
        dayOfMonth: parseField(domRaw, DAY_OF_MONTH),
        month: parseField(monthRaw, MONTH),
        dayOfWeek: parseField(dowRaw, DAY_OF_WEEK),
    };
    // A field starts with `*` means unrestricted/star for the day rule (including `*/n`).
    const dayOfMonthStar = domRaw.startsWith('*');
    const dayOfWeekStar = dowRaw.startsWith('*');
    const parsed: ParsedCron = {
        expression: trimmed,
        ...fields,
        fields,
        dayOfMonthStar,
        dayOfWeekStar,
        matches(date: Date | number): boolean {
            const value = ISO_DATE(date);
            if (Number.isNaN(value.getTime())) return false;
            return matchDate(parsed, value);
        },
    };
    return parsed;
}

/** True when `date` (UTC minute) matches the 5-field cron expression. */
export function cronMatches(expression: string, date: Date | number): boolean {
    return parseCron(expression).matches(date);
}

/**
 * Earliest UTC minute at or after `from` that matches `expression`, or null
 * when nothing matches within `maxDays` (default four years, enough for Feb 29).
 */
export function nextCronTime(expression: string, from: Date | number = new Date(), maxDays = 366 * 4): Date | null {
    const parsed = parseCron(expression);
    const start = ISO_DATE(from);
    if (Number.isNaN(start.getTime())) return null;
    const cursor = new Date(start.getTime());
    cursor.setUTCSeconds(0, 0);
    if (cursor.getTime() < start.getTime()) cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);
    const limit = Math.max(1, Math.floor(maxDays)) * 24 * 60;
    for (let step = 0; step <= limit; step++) {
        if (matchDate(parsed, cursor)) return cursor;
        cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);
    }
    return null;
}
