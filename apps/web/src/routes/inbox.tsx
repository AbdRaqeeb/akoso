import { Inbox } from 'lucide-react';
import { useState } from 'react';
import { ApprovalsSection } from '@/components/approvals';
import { ProblemCard } from '@/components/problems';
import { Chip, Empty, Skeleton } from '@/components/ui';
import { useApprovals, useProblems } from '@/lib/hooks';

export function InboxPage() {
    const problemsQuery = useProblems();
    const approvalsQuery = useApprovals('pending');
    const [project, setProject] = useState('');
    if (problemsQuery.isLoading || approvalsQuery.isLoading) {
        return (
            <div className='mx-auto w-full max-w-3xl px-4 py-6 md:px-6 md:py-8'>
                <Skeleton className='mb-6 h-8 w-64' />
                <Skeleton className='h-40' />
            </div>
        );
    }
    const problems = problemsQuery.data ?? [];
    const approvals = approvalsQuery.data ?? [];
    const waiting = problems.length + approvals.length;
    const projects = [...new Set(problems.map((p) => p.project))];
    const shown = problems.filter((p) => !project || p.project === project);
    return (
        <div className='mx-auto w-full max-w-3xl px-4 py-6 md:px-6 md:py-8'>
            <header className='mb-5'>
                <h1 className='text-[26px] font-semibold tracking-[-0.02em] text-ink'>Needs you</h1>
                <p className='mt-1 text-sm text-ink-2'>
                    {waiting ? `${waiting} waiting. Everything else keeps running.` : 'Nothing is waiting on you.'}
                </p>
                {problemsQuery.error && (
                    <p className='mt-2 text-sm text-bad'>Could not load problems: {problemsQuery.error.message}</p>
                )}
            </header>
            <ApprovalsSection />
            {problems.length > 0 && (
                <div className='mb-5 flex flex-wrap gap-2'>
                    <Chip active={!project} onClick={() => setProject('')}>
                        All <span className='tnum opacity-60'>{problems.length}</span>
                    </Chip>
                    {projects.length > 1 &&
                        projects.map((name) => (
                            <Chip
                                key={name}
                                active={project === name}
                                onClick={() => setProject(project === name ? '' : name)}
                            >
                                {name}
                            </Chip>
                        ))}
                </div>
            )}
            {shown.length ? (
                <div className='rounded-2xl border border-line bg-surface'>
                    {shown.map((p) => (
                        <ProblemCard key={p.id} problem={p} />
                    ))}
                </div>
            ) : approvals.length === 0 ? (
                <Empty icon={<Inbox className='size-7' />} title='Inbox zero'>
                    When an agent hits something it cannot solve, it lands here with the reason and the fix.
                </Empty>
            ) : null}
        </div>
    );
}
