/** Pure routine helpers for the routines page: cron summaries and webhook paths. */

import type { Routine } from './types';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function pad(value: string): string {
    return value.padStart(2, '0');
}

/** A short human summary of common 5-field UTC crons; falls back to the raw expression. */
export function describeCron(expression: string): string {
    const parts = expression.trim().split(/\s+/);
    if (parts.length !== 5) return expression;
    const [minute, hour, dom, month, dow] = parts as [string, string, string, string, string];
    if (minute === '*' && hour === '*' && dom === '*' && month === '*' && dow === '*') return 'Every minute';
    if (/^\*\/\d+$/.test(minute) && hour === '*' && dom === '*' && month === '*' && dow === '*') {
        return `Every ${minute.slice(2)} minutes`;
    }
    if (minute === '0' && /^\*\/\d+$/.test(hour) && dom === '*' && month === '*' && dow === '*') {
        return `Every ${hour.slice(2)} hours`;
    }
    if (/^\d+$/.test(minute) && hour === '*' && dom === '*' && month === '*' && dow === '*') {
        return `Hourly at minute ${pad(minute)}`;
    }
    if (/^\d+$/.test(minute) && /^\d+$/.test(hour) && dom === '*' && month === '*' && dow === '*') {
        return `Daily at ${pad(hour)}:${pad(minute)} UTC`;
    }
    if (/^\d+$/.test(minute) && /^\d+$/.test(hour) && dom === '*' && month === '*' && /^\d$/.test(dow)) {
        const day = WEEKDAYS[Number(dow) % 7];
        return `Every ${day} at ${pad(hour)}:${pad(minute)} UTC`;
    }
    if (/^\d+$/.test(minute) && /^\d+$/.test(hour) && /^\d+$/.test(dom) && month === '*' && dow === '*') {
        return `Monthly on day ${dom} at ${pad(hour)}:${pad(minute)} UTC`;
    }
    if (/^\d+$/.test(minute) && /^\d+$/.test(hour) && /^\d+$/.test(dom) && /^\d+$/.test(month) && dow === '*') {
        return `Yearly on ${month}/${dom} at ${pad(hour)}:${pad(minute)} UTC`;
    }
    return expression;
}

export function webhookPath(routine: Pick<Routine, 'id'>): string {
    return `/hooks/routines/${routine.id}`;
}
