import { CheckCheck, CircleCheck, Inbox } from 'lucide-react';
import { PluginPanels } from '@/components/plugins';
import { ProblemCard } from '@/components/problems';
import { SessionsSection } from '@/components/sessions';
import { Badge, Empty, PipelineBar, Skeleton } from '@/components/ui';
import { RUN_ACTIVE, RUN_STATE_LABEL } from '@/lib/format';
import { useApprovals, useIssues, useProblems, useProjects, useRuns } from '@/lib/hooks';
import { needsYouCounts, needsYouHeadline } from '@/lib/needs-you';
import { overviewRunGroups } from '@/lib/overview';
import type { PipelineRun, Run } from '@/lib/types';

function Page({ children }: { children: React.ReactNode }) {
    return <div className='mx-auto w-full max-w-3xl px-4 py-6 md:px-6 md:py-8'>{children}</div>;
}

function RunRow({ run }: { run: Run }) {
    return (
        <a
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
                        verdict: run.data.verdict === 'PASS' || run.data.verdict === 'FAIL' ? run.data.verdict : null,
                        checks: (run.data.checks as PipelineRun['checks']) ?? null,
                    } as PipelineRun
                }
            />
        </a>
    );
}

export function OverviewPage() {
    const projects = useProjects();
    const issues = useIssues();
    const runs = useRuns();
    const problemsQuery = useProblems();
    const approvalsQuery = useApprovals('pending');
    const problems = problemsQuery.data ?? [];
    const approvals = approvalsQuery.data ?? [];
    if (projects.isLoading || issues.isLoading || problemsQuery.isLoading || approvalsQuery.isLoading) {
        return (
            <Page>
                <Skeleton className='mb-3 h-8 w-64' />
                <Skeleton className='mb-10 h-4 w-80' />
                <Skeleton className='h-40' />
            </Page>
        );
    }
    const counts = needsYouCounts(problems, approvals);
    const { running, readyToMerge, waitingForVerifier } = overviewRunGroups(runs.data ?? []);
    const openCount = (issues.data ?? []).filter((i) => !['done', 'cancelled'].includes(i.status)).length;

    return (
        <Page>
            <header className='mb-6'>
                <h1 className='text-[26px] font-semibold tracking-[-0.02em] text-ink'>
                    {needsYouHeadline(counts.total)}
                </h1>
                <p className='mt-1 text-sm text-ink-2'>
                    {running.length} running · {projects.data?.length ?? 0} projects · {openCount} open tasks
                </p>
                {counts.total > 0 && (
                    <p className='mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-2'>
                        <a href='/inbox' className='font-medium text-accent hover:underline'>
                            Needs you ({counts.problems})
                        </a>
                        <span aria-hidden>·</span>
                        <a href='/approvals' className='font-medium text-accent hover:underline'>
                            Approvals ({counts.approvals})
                        </a>
                    </p>
                )}
            </header>

            {problems.length ? (
                <>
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
                    {approvals.length > 0 && (
                        <a
                            href='/approvals'
                            className='mt-3 flex items-center gap-3 rounded-2xl border border-line bg-surface px-5 py-3 text-sm text-ink-2 hover:bg-sunken/60'
                        >
                            <CheckCheck className='size-5 shrink-0 text-wait' />
                            <span>
                                <span className='font-medium text-ink'>
                                    {approvals.length} pending approval{approvals.length === 1 ? '' : 's'}
                                </span>{' '}
                                waiting for a decision.
                            </span>
                            <span className='ml-auto shrink-0 font-medium text-accent'>Review approvals</span>
                        </a>
                    )}
                </>
            ) : approvals.length > 0 ? (
                <a
                    href='/approvals'
                    className='flex items-center gap-3 rounded-2xl border border-line bg-surface px-5 py-4 text-sm text-ink-2 hover:bg-sunken/60'
                >
                    <CheckCheck className='size-5 shrink-0 text-wait' />
                    <span>
                        <span className='font-medium text-ink'>
                            {approvals.length} approval{approvals.length === 1 ? '' : 's'} waiting for you
                        </span>
                        . No problems need fixing right now.
                    </span>
                    <span className='ml-auto shrink-0 font-medium text-accent'>Review approvals</span>
                </a>
            ) : (
                <div className='flex items-center gap-3 rounded-2xl border border-line bg-surface px-5 py-4 text-sm text-ink-2'>
                    <CircleCheck className='size-5 text-done' />
                    Nothing is waiting on you.
                </div>
            )}

            <h2 className='mt-8 mb-3 text-[15px] font-semibold text-ink'>Running now</h2>
            {running.length ? (
                <div className='divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface'>
                    {running.map((run) => (
                        <RunRow key={run.id} run={run} />
                    ))}
                </div>
            ) : (
                <Empty icon={<Inbox className='size-7' />} title='No agents are working right now' />
            )}

            {readyToMerge.length > 0 && (
                <>
                    <h2 className='mt-8 mb-3 text-[15px] font-semibold text-ink'>Ready to merge</h2>
                    <div className='divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface'>
                        {readyToMerge.map((run) => (
                            <RunRow key={run.id} run={run} />
                        ))}
                    </div>
                </>
            )}

            {waitingForVerifier.length > 0 && (
                <>
                    <h2 className='mt-8 mb-3 text-[15px] font-semibold text-ink'>Waiting for verifier</h2>
                    <div className='divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface'>
                        {waitingForVerifier.map((run) => (
                            <RunRow key={run.id} run={run} />
                        ))}
                    </div>
                </>
            )}

            <SessionsSection />
            <PluginPanels placement='overview' />
        </Page>
    );
}
