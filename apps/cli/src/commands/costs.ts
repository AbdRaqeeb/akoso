/** `akoso costs`: cost totals, grouped breakdown and monthly series from the local database. */

import { parseArgs } from 'node:util';
import { COST_GROUP_BYS, type CostGroupBy, type CostTotals, newCostRepository, newCostService } from '@akoso/core';
import { cliAccess, cliAdmin } from '../auth';
import { resolveProject, usageError, withDatabase } from '../context';
import { output } from '../output';

function checkDate(label: 'from' | 'to', value: string | undefined): string | undefined {
    if (value === undefined) return undefined;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw usageError(`--${label} must be a date (YYYY-MM-DD)`);
    const parsed = new Date(`${value}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
        throw usageError(`--${label} is not a valid date: ${value}`);
    }
    return value;
}

function usd(value: number): string {
    if (!value) return '$0.00';
    if (value < 0.01) return '<$0.01';
    return `$${value.toFixed(2)}`;
}

function totalLine(label: string, totals: CostTotals): string {
    return `${label}: ${usd(totals.costUsd)} · ${totals.tokensIn} in / ${totals.tokensOut} out / ${totals.tokensCached} cached tokens (${totals.tokensTotal} total) · ${totals.runs} run${totals.runs === 1 ? '' : 's'}`;
}

export function costs(argv: string[]): number {
    const { values } = parseArgs({
        args: argv,
        options: {
            project: { type: 'string', short: 'p' },
            by: { type: 'string' },
            from: { type: 'string' },
            to: { type: 'string' },
            json: { type: 'boolean' },
        },
    });
    const by: CostGroupBy = values.by === undefined ? 'agent' : (values.by as CostGroupBy);
    if (!COST_GROUP_BYS.includes(by)) {
        throw usageError(`--by must be one of: ${COST_GROUP_BYS.join(', ')}`);
    }
    const from = checkDate('from', values.from);
    const to = checkDate('to', values.to);
    if (from && to && from > to) throw usageError('--from must not be after --to');

    return withDatabase((db) => {
        let projects: string[] | undefined;
        if (values.project) {
            projects = [resolveProject(db, values.project).project];
        } else {
            const admin = cliAdmin(db);
            if (admin) projects = cliAccess(db).visibleProjects(admin);
        }
        const service = newCostService({ cost: newCostRepository({ DB: db }) });
        const report = service.report({ projects, from, to }, by);
        if (values.json) {
            output.log(JSON.stringify(report, null, 2));
            return 0;
        }
        output.log(totalLine('Total', report.totals));
        if (!report.buckets.length && !report.monthly.length) {
            output.log('No costs recorded yet.');
            return 0;
        }
        output.log(`\nBy ${by}:`);
        if (!report.buckets.length) output.log('  (none)');
        for (const bucket of report.buckets) {
            output.log(
                `  ${bucket.label.padEnd(24)} ${usd(bucket.costUsd).padStart(9)}  ${bucket.tokensIn} in / ${bucket.tokensOut} out / ${bucket.tokensCached} cached  ${bucket.runs} run${bucket.runs === 1 ? '' : 's'}`
            );
        }
        output.log('\nBy month:');
        if (!report.monthly.length) output.log('  (none)');
        for (const month of report.monthly) {
            output.log(
                `  ${month.month}  ${usd(month.costUsd).padStart(9)}  ${month.tokensIn} in / ${month.tokensOut} out / ${month.tokensCached} cached  ${month.runs} run${month.runs === 1 ? '' : 's'}`
            );
        }
        return 0;
    });
}
