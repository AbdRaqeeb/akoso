import { CircleCheck, Inbox } from 'lucide-react';
import { PluginPanels } from '@/components/plugins';
import { ProblemCard } from '@/components/problems';
import { SessionsSection } from '@/components/sessions';
import { Badge, Empty, PipelineBar, Skeleton } from '@/components/ui';
import { RUN_ACTIVE, RUN_STATE_LABEL } from '@/lib/format';
import { useIssues, useProblems, useProjects, useRuns } from '@/lib/hooks';
import type { PipelineRun, Run } from '@/lib/types';

function Page({ children }: { children: React.ReactNode }) {
    return <div className='mx-auto w-full max-w-3xl px-4 py-6 md:px-6 md:py-8'>{children}</div>;
}

export function OverviewPage() {
    const projects = useProjects();
    const issues = useIssues();
    const runs = useRuns();
    const problemsQuery = useProblems();
    const problems = problemsQuery.data ?? [];
    if (projects.isLoading || issues.isLoading || problemsQuery.isLoading) {
        return (
            <Page>
                <Skeleton className='mb-3 h-8 w-64' />
                <Skeleton className='mb-10 h-4 w-80' />
                <Skeleton className='h-40' />
            </Page>
        );
    }
    const latest = new Map<string, Run>();
    for (const run of runs.data ?? []) {
        const id = `${run.project}\t${run.task}`;
        if (!latest.has(id)) latest.set(id, run);
    }
    const active = [...latest.values()].filter(
        (run) => RUN_ACTIVE.has(run.state) || run.state === 'built' || run.state === 'passed'
    );
    const openCount = (issues.data ?? []).filter((i) => !['done', 'cancelled'].includes(i.status)).length;

    return (
        <Page>
            <header className='mb-6'>
                <h1 className='text-[26px] font-semibold tracking-[-0.02em] text-ink'>
                    {problems.length
                        ? `${problems.length} thing${problems.length === 1 ? '' : 's'} need${problems.length === 1 ? 's' : ''} you`
                        : 'All clear'}
                </h1>
                <p className='mt-1 text-sm text-ink-2'>
                    {active.length} running · {projects.data?.length ?? 0} projects · {openCount} open tasks
                </p>
            </header>

            {problems.length ? (
                <section aria-label='Needs you' className='rounded-2xl border border-line bg-surface'>
                    {problems.slice(0, 4).map((p) => (
                        <ProblemCard key={p.id} problem={p} />
                    ))}
                    {problems.length > 4 && (
                        <a
                            href='/inbox'
                            className='flex items-center gap-1.5 border-t border-line px-5 py-3 text-sm font-medium text-accent hover:underline'
                        >
                            See all {problems.length} in Needs you
                        </a>
                    )}
                </section>
            ) : (
                <div className='flex items-center gap-3 rounded-2xl border border-line bg-surface px-5 py-4 text-sm text-ink-2'>
                    <CircleCheck className='size-5 text-done' />
                    Nothing is waiting on you.
                </div>
            )}

            <h2 className='mt-8 mb-3 text-[15px] font-semibold text-ink'>Running now</h2>
            {active.length ? (
                <div className='divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface'>
                    {active.map((run) => (
                        <a
                            key={run.id}
                            href={`/?project=${encodeURIComponent(run.project)}&issue=${encodeURIComponent(run.task)}`}
                            className='block px-5 py-3 hover:bg-sunken/60'
                        >
                            <div className='flex items-center gap-2'>
                                <Badge tone={RUN_ACTIVE.has(run.state) ? 'live' : 'merge'}>
                                    {RUN_STATE_LABEL[run.state] ?? run.state}
                                </Badge>
                                <span className='font-mono text-[13px] text-ink-3'>
                                    {run.project} · {run.task}
                                </span>
                                {run.step && <span className='truncate text-[13px] text-ink-2'>{run.step}</span>}
                            </div>
                            <PipelineBar
                                className='mt-2'
                                run={
                                    {
                                        state: run.state,
                                        step: run.step,
                                        verdict:
                                            run.data.verdict === 'PASS' || run.data.verdict === 'FAIL'
                                                ? run.data.verdict
                                                : null,
                                        checks: (run.data.checks as PipelineRun['checks']) ?? null,
                                    } as PipelineRun
                                }
                            />
                        </a>
                    ))}
                </div>
            ) : (
                <Empty icon={<Inbox className='size-7' />} title='No agents are working right now' />
            )}

            <SessionsSection />
            <PluginPanels placement='overview' />
        </Page>
    );
}
