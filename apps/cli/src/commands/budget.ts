/** `akoso budget`: set, list (with current-month spend) and remove monthly USD caps. */

import { parseArgs } from 'node:util';
import { getProject } from '@akoso/config';
import { BUDGET_SCOPES, type BudgetScope, newBudgetServiceFromDb, newPortfolioRepository } from '@akoso/core';
import { usageError, withDatabase } from '../context';
import { output } from '../output';

const USAGE = `Usage: akoso budget <command> [options]

  set <agent|project|portfolio> <target> <usd> [--json]
                                          Create or update a monthly cap
  list [--json]                           Show caps with this month's spend and percent
  remove <scope> <target> [--json]        Remove a budget`;

function parseScope(value: string | undefined): BudgetScope {
    if (!value || !(BUDGET_SCOPES as readonly string[]).includes(value)) {
        throw usageError(`scope must be one of: ${BUDGET_SCOPES.join(', ')}`);
    }
    return value as BudgetScope;
}

function parseCap(value: string | undefined): number {
    if (value === undefined) throw usageError('usage: akoso budget set <scope> <target> <usd>');
    const cap = Number(value.replace(/^\$/, ''));
    if (!Number.isFinite(cap) || cap <= 0) throw usageError('<usd> must be a positive number');
    return cap;
}

export function budget(argv: string[]): number {
    const [sub, ...rest] = argv;
    if (!sub || sub === 'help' || sub === '--help' || sub === '-h') {
        output.log(USAGE);
        return sub ? 0 : 2;
    }
    return withDatabase((db) => {
        const service = newBudgetServiceFromDb({ DB: db });
        switch (sub) {
            case 'set': {
                const { values, positionals } = parseArgs({
                    args: rest,
                    options: { json: { type: 'boolean' } },
                    allowPositionals: true,
                });
                const [rawScope, rawTarget, rawCap] = positionals;
                const scope = parseScope(rawScope);
                const target = (rawTarget ?? '').trim();
                if (!target) throw usageError('usage: akoso budget set <scope> <target> <usd>');
                const cap = parseCap(rawCap);
                if (scope === 'project' && !getProject(db, target)) {
                    throw usageError(`unknown project: ${target}`);
                }
                let resolved = target;
                if (scope === 'portfolio') {
                    const found = newPortfolioRepository({ DB: db }).findByTarget(target);
                    if (!found) throw usageError(`unknown portfolio: ${target}`);
                    resolved = found.id;
                }
                const existing = service.getByScopeTarget(scope, resolved);
                const saved = service.set({ scope, target: resolved, monthlyCapUsd: cap }, 'cli');
                if (values.json) {
                    output.log(JSON.stringify(saved, null, 2));
                } else {
                    output.log(
                        `${existing ? 'Updated' : 'Created'} ${scope} budget for ${resolved}: $${saved.monthlyCapUsd.toFixed(2)}/month`
                    );
                }
                return 0;
            }
            case 'list': {
                const { values } = parseArgs({
                    args: rest,
                    options: { json: { type: 'boolean' } },
                    allowPositionals: false,
                });
                const statuses = service.status();
                if (values.json) {
                    output.log(JSON.stringify(statuses, null, 2));
                    return 0;
                }
                if (!statuses.length) {
                    output.log('No budgets configured.');
                    return 0;
                }
                for (const item of statuses) {
                    const disabled = item.enabled ? '' : ' (disabled)';
                    const overridden = item.approvalId ? ` (approved override #${item.approvalId})` : '';
                    output.log(
                        `${item.scope.padEnd(9)} ${item.target.padEnd(20)} $${item.spendUsd.toFixed(2)} / $${item.capUsd.toFixed(2)}  ${String(item.percent).padStart(6)}%  ${item.state.padEnd(10)} ${item.period}${disabled}${overridden}`
                    );
                }
                return 0;
            }
            case 'remove': {
                const { values, positionals } = parseArgs({
                    args: rest,
                    options: { json: { type: 'boolean' } },
                    allowPositionals: true,
                });
                const [rawScope, rawTarget] = positionals;
                const scope = parseScope(rawScope);
                const target = (rawTarget ?? '').trim();
                if (!target) throw usageError('usage: akoso budget remove <scope> <target>');
                const existing = service.getByScopeTarget(scope, target);
                if (!existing) throw usageError(`no budget for ${scope} ${target}`, 1);
                service.remove(existing.id);
                if (values.json) {
                    output.log(JSON.stringify({ removed: true, id: existing.id }, null, 2));
                } else {
                    output.log(`Removed ${scope} budget for ${target}`);
                }
                return 0;
            }
            default:
                throw usageError(`unknown budget command: ${sub}\n\n${USAGE}`);
        }
    });
}
