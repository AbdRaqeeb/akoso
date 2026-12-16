import type { RunResult } from '@akoso/adapter-sdk';
import type { Run } from './run';

export const COST_GROUP_BYS = ['agent', 'issue', 'project', 'model', 'month'] as const;
export type CostGroupBy = (typeof COST_GROUP_BYS)[number];

export interface Cost {
    id: number;
    ts: string;
    project: string;
    task: string | null;
    runId: number | null;
    agent: string | null;
    runner: string | null;
    model: string | null;
    inputTokens: number;
    outputTokens: number;
    cacheTokens: number;
    costUsd: number;
}

/** Filters for cost queries. `from`/`to` are inclusive UTC dates (YYYY-MM-DD). */
export interface CostFilter {
    project?: string;
    /** Only cost rows attributed to this agent name (covers agent budgets). */
    agent?: string;
    projects?: string[];
    task?: string;
    from?: string;
    to?: string;
}

export interface CostListFilter extends CostFilter {
    limit?: number;
}

export interface CostTotals {
    costUsd: number;
    tokensIn: number;
    tokensOut: number;
    tokensCached: number;
    tokensTotal: number;
    runs: number;
}

export interface CostBucket extends CostTotals {
    key: string;
    label: string;
}

export interface CostMonth extends CostTotals {
    month: string;
}

export interface CostAggregate extends CostTotals {
    key: string;
}

export interface CostReport {
    totals: CostTotals;
    buckets: CostBucket[];
    monthly: CostMonth[];
}

export interface CostRecordInput {
    agent: string;
    runner: string;
    model?: string;
    result: Pick<RunResult, 'usage'>;
}

export interface CostHistoryInput {
    ts: string;
    project: string;
    task?: string | null;
    runId?: number | null;
    agent?: string | null;
    runner?: string | null;
    model?: string | null;
    inputTokens?: number;
    outputTokens?: number;
    cacheTokens?: number;
    costUsd: number;
}

export interface CostRepository {
    record(run: Pick<Run, 'id' | 'project' | 'task'>, entry: CostRecordInput): void;
    insertHistory(input: CostHistoryInput): void;
    deleteForRun(runId: number): void;
    list(filter?: CostListFilter): Cost[];
    /** Aggregate cost and tokens over a group: agent, issue, project, runner/model or month. */
    summarize(filter: CostFilter | undefined, by: CostGroupBy): CostAggregate[];
    /** Overall totals (zeros when nothing matches). */
    totals(filter?: CostFilter): CostTotals;
}

export interface CostService {
    totals(filter?: CostFilter): CostTotals;
    by(by: CostGroupBy, filter?: CostFilter): CostBucket[];
    monthly(filter?: CostFilter): CostMonth[];
    /** One issue's totals in a project (zeros when it has no cost rows yet). */
    issue(project: string, task: string, filter?: Pick<CostFilter, 'from' | 'to'>): CostTotals;
    report(filter?: CostFilter, by?: CostGroupBy): CostReport;
}
