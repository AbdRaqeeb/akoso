import { describe, expect, test } from 'bun:test';
import { cronMatches, isAppError, nextCronTime, parseCron } from '../src';

const at = (iso: string) => new Date(iso);

describe('cron parser', () => {
    test('parses all five fields including wildcard, number, list, range and step syntax', () => {
        const parsed = parseCron('*/15 9-17 1,15 1-12/3 0-7');
        expect(parsed.expression).toBe('*/15 9-17 1,15 1-12/3 0-7');
        expect(parsed.minute).toEqual([0, 15, 30, 45]);
        expect(parsed.hour).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17]);
        expect(parsed.dayOfMonth).toEqual([1, 15]);
        expect(parsed.month).toEqual([1, 4, 7, 10]);
        expect(parsed.dayOfWeek).toEqual([0, 1, 2, 3, 4, 5, 6]);
        expect(parsed.fields.minute).toEqual(parsed.minute);

        expect(parseCron('5/20 * * * *').minute).toEqual([5, 25, 45]);
        expect(parseCron('1-10/2 * * * *').minute).toEqual([1, 3, 5, 7, 9]);
        expect(parseCron('0,30 * * * *').minute).toEqual([0, 30]);
        expect(parseCron('0 0 * * 7').dayOfWeek).toEqual([0]);
        expect(parseCron('0 0 * * 5-7').dayOfWeek).toEqual([0, 5, 6]);
    });

    test('matches UTC minutes across syntaxes and both Sunday forms', () => {
        const date = at('2030-01-06T09:30:00Z'); // Sunday
        expect(cronMatches('30 9 * * *', date)).toBe(true);
        expect(cronMatches('30 9 * * 0', date)).toBe(true);
        expect(cronMatches('30 9 * * 7', date)).toBe(true);
        expect(cronMatches('*/15 9-17 * * 0', date)).toBe(true);
        expect(cronMatches('0,30 9 * * 0', date)).toBe(true);
        expect(cronMatches('30 9 6 1 0', date)).toBe(true);
        expect(cronMatches('30 9 * * *', date.getTime())).toBe(true);

        expect(cronMatches('31 9 * * *', date)).toBe(false);
        expect(cronMatches('30 10 * * *', date)).toBe(false);
        expect(cronMatches('30 9 5 * *', date)).toBe(false);
        expect(cronMatches('30 9 * 2 *', date)).toBe(false);
        expect(cronMatches('30 9 * * 1', date)).toBe(false);
    });

    test('uses standard day-of-month/day-of-week OR rule when both are restricted', () => {
        const first = at('2030-01-01T00:00:00Z'); // Tuesday, day 1
        const monday = at('2030-01-07T00:00:00Z'); // Monday, day 7
        const other = at('2030-01-08T00:00:00Z'); // Tuesday, day 8
        expect(cronMatches('0 0 1 * 1', first)).toBe(true);
        expect(cronMatches('0 0 1 * 1', monday)).toBe(true);
        expect(cronMatches('0 0 1 * 1', other)).toBe(false);

        // With one day field a wildcard, both conditions apply.
        expect(cronMatches('0 0 1 * *', first)).toBe(true);
        expect(cronMatches('0 0 1 * *', monday)).toBe(false);
        expect(cronMatches('0 0 * * 1', first)).toBe(false);
        expect(cronMatches('0 0 * * 1', monday)).toBe(true);
    });

    test('rejects invalid field counts, values, ranges and steps with cron/invalid', () => {
        const bad = [
            '',
            '   ',
            '* * * *',
            '* * * * * *',
            '60 * * * *',
            '* 24 * * *',
            '* * 0 * *',
            '* * 32 * *',
            '* * * 0 *',
            '* * * 13 *',
            '* * * * 8',
            '*/0 * * * *',
            '*/x * * * *',
            '5-1 * * * *',
            '1-60 * * * *',
            '1,,2 * * * *',
            '1, * * * *',
            '5-3/2 * * * *',
            '* * * JAN *',
            '? * * * *',
            '* * * * MON',
            '1/2/3 * * * *',
            '1-2-3 * * * *',
        ];
        for (const expression of bad) {
            try {
                parseCron(expression);
                throw new Error(`expected ${JSON.stringify(expression)} to fail`);
            } catch (error) {
                expect(isAppError(error, 'cron/invalid')).toBe(true);
            }
        }
    });

    test('nextCronTime finds the next matching UTC minute and handles impossible dates', () => {
        expect(nextCronTime('30 9 * * *', at('2030-01-01T09:00:00Z'))?.toISOString()).toBe('2030-01-01T09:30:00.000Z');
        expect(nextCronTime('30 9 * * *', at('2030-01-01T09:30:00Z'))?.toISOString()).toBe('2030-01-01T09:30:00.000Z');
        expect(nextCronTime('30 9 * * *', at('2030-01-01T09:30:01Z'))?.toISOString()).toBe('2030-01-02T09:30:00.000Z');
        expect(nextCronTime('*/15 * * * *', at('2030-01-01T09:07:00Z'))?.toISOString()).toBe(
            '2030-01-01T09:15:00.000Z'
        );
        expect(nextCronTime('0 0 31 2 *', at('2030-01-01T00:00:00Z'))).toBeNull();
        expect(nextCronTime('0 0 29 2 *', at('2030-03-01T00:00:00Z'))?.toISOString()).toBe('2032-02-29T00:00:00.000Z');
    });
});
