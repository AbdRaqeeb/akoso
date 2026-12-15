import type { Tone } from '@/components/ui';
import { RUN_ACTIVE } from './format';
import type { PipelineRun, Run } from './types';

/** Badge colour for a run state. */
export function runTone(state: string): Tone {
    if (state === 'merged') return 'done';
    if (state === 'passed' || state === 'merging' || state === 'verifying' || state === 'built') return 'merge';
    if (state === 'failed') return 'bad';
    if (state === 'needs-human' || state === 'waiting') return 'wait';
    if (RUN_ACTIVE.has(state)) return 'live';
    return 'idle';
}

/** The shape the pipeline bar draws from. */
export function pipelineOf(run: Run): PipelineRun {
    return {
        state: run.state,
        step: run.step,
        verdict: run.data.verdict === 'PASS' || run.data.verdict === 'FAIL' ? run.data.verdict : null,
        checks: (run.data.checks as PipelineRun['checks']) ?? null,
    } as PipelineRun;
}

/** Link to the card for a run's task on the board. */
export function cardHref(project: string, task: string): string {
    return `/?project=${encodeURIComponent(project)}&issue=${encodeURIComponent(task)}`;
}

export function money(usd: number): string {
    if (!usd) return '—';
    return usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`;
}
