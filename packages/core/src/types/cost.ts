import type { RunResult } from '@akoso/adapter-sdk';
import type { Run } from './run';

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

export interface CostRecordInput {
    agent: string;
    runner: string;
    model?: string;
    result: Pick<RunResult, 'usage'>;
}

export interface CostRepository {
    record(run: Pick<Run, 'id' | 'project' | 'task'>, entry: CostRecordInput): void;
    list(filter?: { project?: string; limit?: number }): Cost[];
}
