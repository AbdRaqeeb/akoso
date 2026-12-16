/** Cost service: totals, grouped breakdowns, monthly series and per-issue lookups. */

import type {
    CostBucket,
    CostFilter,
    CostGroupBy,
    CostMonth,
    CostReport,
    CostService,
    CostTotals,
} from '../types/cost';
import type { Repository } from '../types/repository';

function bucketLabel(by: CostGroupBy, key: string): string {
    if (by === 'issue') {
        const at = key.indexOf(':');
        return at >= 0 ? `${key.slice(0, at)} · ${key.slice(at + 1)}` : key;
    }
    return key;
}

export function newCostService(repo: Pick<Repository, 'cost'>): CostService {
    const costs = repo.cost;

    function totals(filter: CostFilter = {}): CostTotals {
        return costs.totals(filter);
    }

    function by(group: CostGroupBy, filter: CostFilter = {}): CostBucket[] {
        return costs.summarize(filter, group).map((row) => ({
            key: row.key,
            label: bucketLabel(group, row.key),
            costUsd: row.costUsd,
            tokensIn: row.tokensIn,
            tokensOut: row.tokensOut,
            tokensCached: row.tokensCached,
            tokensTotal: row.tokensTotal,
            runs: row.runs,
        }));
    }

    function monthly(filter: CostFilter = {}): CostMonth[] {
        return costs.summarize(filter, 'month').map((row) => ({
            month: row.key,
            costUsd: row.costUsd,
            tokensIn: row.tokensIn,
            tokensOut: row.tokensOut,
            tokensCached: row.tokensCached,
            tokensTotal: row.tokensTotal,
            runs: row.runs,
        }));
    }

    function issue(project: string, task: string, filter: Pick<CostFilter, 'from' | 'to'> = {}): CostTotals {
        return costs.totals({ project, task, from: filter.from, to: filter.to });
    }

    function report(filter: CostFilter = {}, group: CostGroupBy = 'agent'): CostReport {
        return {
            totals: totals(filter),
            buckets: by(group, filter),
            monthly: monthly(filter),
        };
    }

    return { totals, by, monthly, issue, report };
}
