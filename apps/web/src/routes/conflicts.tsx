/** Prepared route for T11's conflict resolver, reached from merge-conflict problems. */

import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { GitMerge } from 'lucide-react';
import { Badge, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { problemIssuePath } from '@/lib/problems';

export function ConflictsPage() {
    const { name, key } = useParams({ strict: false }) as { name: string; key: string };
    const id = `${name}:${key}`;
    const query = useQuery({
        queryKey: ['problem', id],
        queryFn: () => api.problem(id),
        retry: false,
    });
    const detail = query.data;
    const files = detail?.conflictFiles ?? [];
    return (
        <div className='mx-auto w-full max-w-3xl px-4 py-6 md:px-6 md:py-8'>
            <header className='mb-5 min-w-0'>
                <p className='font-mono text-[13px] text-ink-3'>
                    {name} · {key}
                </p>
                <h1 className='mt-1 flex flex-wrap items-center gap-2 text-[26px] font-semibold tracking-[-0.02em] text-ink'>
                    Resolve conflicts
                    <GitMerge className='size-5 text-ink-3' />
                </h1>
            </header>
            {query.isLoading && <Skeleton className='h-40' />}
            {!query.isLoading && !detail && (
                <div className='rounded-2xl border border-line bg-surface px-5 py-4'>
                    <p className='text-sm text-ink-2'>
                        {query.error?.message ?? 'There is nothing to resolve for this task right now.'}
                    </p>
                    <a
                        href={problemIssuePath({ project: name, task: key }) ?? '/'}
                        className='mt-3 inline-flex text-sm font-medium text-accent hover:underline'
                    >
                        Open the task
                    </a>
                </div>
            )}
            {detail && (
                <div className='space-y-4'>
                    <section className='rounded-2xl border border-line bg-surface p-5'>
                        <Badge tone='merge'>Merge conflict</Badge>
                        <h2 className='mt-2 text-[17px] leading-snug font-semibold text-ink'>{detail.headline}</h2>
                        <p className='mt-1 text-sm text-ink-2'>{detail.summary}</p>
                        <p className='mt-2 text-sm text-ink-2'>{detail.next}</p>
                    </section>
                    <section className='rounded-2xl border border-line bg-surface p-5'>
                        <h3 className='text-[15px] font-semibold text-ink'>Conflicting files</h3>
                        {files.length ? (
                            <ul className='mt-2 divide-y divide-line overflow-hidden rounded-xl border border-line bg-bg'>
                                {files.map((file) => (
                                    <li key={file} className='px-3 py-2 font-mono text-[12.5px] break-all text-ink-2'>
                                        {file}
                                    </li>
                                ))}
                            </ul>
                        ) : (
                            <p className='mt-1 text-sm text-ink-3'>No conflicting files right now. Retry the merge.</p>
                        )}
                        <p className='mt-3 text-[13px] text-ink-3'>
                            Use “Let the agent fix it” or “Retry merge” from Needs you while the interactive resolver is
                            being prepared.
                        </p>
                        <a
                            href={problemIssuePath({ project: name, task: key }) ?? '/'}
                            className='mt-3 inline-flex text-sm font-medium text-accent hover:underline'
                        >
                            Back to the task
                        </a>
                    </section>
                </div>
            )}
        </div>
    );
}
