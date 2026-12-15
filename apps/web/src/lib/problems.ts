/** Build the "needs you" list from blocked issues and the latest failed runs. */

import type { Issue, Problem, Run, RunAction } from './types';

export function buildProblems(issues: Issue[], runs: Run[]): Problem[] {
    const latest = new Map<string, Run>();
    for (const run of runs) {
        const id = `${run.project}\t${run.task}`;
        if (!latest.has(id)) latest.set(id, run);
    }
    const out: Problem[] = [];
    for (const run of latest.values()) {
        if (run.state !== 'needs-human' && run.state !== 'failed') continue;
        const reason = String(run.data.error ?? run.data.issues ?? run.step ?? run.state);
        const actions: RunAction[] = ['resume', 'run', 'clean'];
        if (run.state === 'needs-human' && run.data.verdict === 'PASS' && String(run.step ?? '').startsWith('merge')) {
            actions.unshift('merge');
        }
        out.push({
            id: `${run.project}/${run.task}`,
            project: run.project,
            task: run.task,
            kind: run.state,
            headline: `${run.task}: ${reason.split('\n')[0]?.slice(0, 120) || run.state}`,
            summary: reason,
            actions,
        });
    }
    const seen = new Set(out.map((p) => p.id));
    for (const issue of issues) {
        const id = `${issue.project}/${issue.key}`;
        if (issue.status !== 'blocked' || seen.has(id)) continue;
        out.push({
            id,
            project: issue.project,
            task: issue.key,
            kind: 'blocked',
            headline: issue.title,
            summary: issue.blockedBy.length ? `Waiting on ${issue.blockedBy.join(', ')}` : 'Blocked',
            actions: ['run'],
        });
    }
    return out;
}
