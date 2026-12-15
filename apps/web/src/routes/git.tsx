import { useQuery } from '@tanstack/react-query';
import { GitBranch } from 'lucide-react';
import { useState } from 'react';
import { Select, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { shortPath } from '@/lib/format';
import { useProjects } from '@/lib/hooks';

/** With `project`, the page shows that project only, without its own header and picker (inside a project page). */
export function GitPage({ project: fixed }: { project?: string } = {}) {
    const projects = useProjects();
    const names = (projects.data ?? []).map((p) => p.name);
    const [project, setProject] = useState('');
    const active = fixed || project || names[0] || '';
    const { data, isLoading } = useQuery({
        queryKey: ['git', active],
        queryFn: () => api.git(active),
        enabled: Boolean(active),
        refetchInterval: 15_000,
    });
    return (
        <div className='mx-auto w-full max-w-3xl px-4 py-6 md:px-6 md:py-8'>
            {!fixed && (
                <header className='mb-5 flex flex-wrap items-center gap-3'>
                    <h1 className='text-[26px] font-semibold tracking-[-0.02em] text-ink'>Git</h1>
                    <div className='ml-auto w-56'>
                        <Select value={active} onChange={setProject} aria-label='Project'>
                            {names.length === 0 && <option value=''>No projects</option>}
                            {names.map((name) => (
                                <option key={name} value={name}>
                                    {name}
                                </option>
                            ))}
                        </Select>
                    </div>
                </header>
            )}
            {!active && <p className='text-sm text-ink-3'>Register a project first.</p>}
            {isLoading && <Skeleton className='h-64' />}
            {data && (
                <div className='space-y-4'>
                    <div className='rounded-2xl border border-line bg-surface p-5'>
                        <div className='flex flex-wrap items-center gap-2'>
                            <GitBranch className='size-4 text-ink-3' />
                            <span className='font-mono text-[15px] font-medium text-ink'>
                                {data.git.branch || 'detached'}
                            </span>
                            <span className={data.git.clean ? 'text-[13px] text-done' : 'text-[13px] text-warn-ink'}>
                                {data.git.clean ? 'clean' : `${data.git.changes ?? 0} uncommitted change(s)`}
                            </span>
                        </div>
                        {data.git.subject && <p className='mt-2 text-sm text-ink-2'>{data.git.subject}</p>}
                        <p className='mt-1 font-mono text-xs text-ink-3'>
                            {data.git.short} · {data.git.when}
                        </p>
                        {data.git.remote && (
                            <p className='mt-2 truncate font-mono text-xs text-ink-3'>
                                {data.git.remote}
                                {data.git.upstream &&
                                    ` (${data.git.upstream}${data.git.ahead ? `, ahead ${data.git.ahead}` : ''}${data.git.behind ? `, behind ${data.git.behind}` : ''})`}
                            </p>
                        )}
                    </div>

                    <div className='rounded-2xl border border-line bg-surface p-5'>
                        <h2 className='mb-2 text-[15px] font-semibold text-ink'>
                            Branches ({data.git.branchCount ?? 0})
                        </h2>
                        <ul className='divide-y divide-line'>
                            {(data.branches ?? []).slice(0, 20).map((branch) => (
                                <li key={branch.name} className='flex items-center gap-2 py-1.5 font-mono text-[13px]'>
                                    <span
                                        className={
                                            branch.current
                                                ? 'size-1.5 rounded-full bg-live'
                                                : 'size-1.5 rounded-full bg-line-strong'
                                        }
                                    />
                                    <span className={branch.current ? 'text-ink' : 'text-ink-2'}>{branch.name}</span>
                                    <span className='ml-auto text-xs text-ink-3'>{branch.sha}</span>
                                </li>
                            ))}
                        </ul>
                    </div>

                    <div className='rounded-2xl border border-line bg-surface p-5'>
                        <h2 className='mb-2 text-[15px] font-semibold text-ink'>
                            Worktrees ({data.git.worktrees ?? 0})
                        </h2>
                        <ul className='divide-y divide-line'>
                            {(data.worktrees ?? []).map((wt) => (
                                <li key={wt.path} className='flex flex-wrap items-center gap-2 py-1.5 text-[13px]'>
                                    <span className='font-mono text-ink-2'>{wt.branch || '(detached)'}</span>
                                    <span className='ml-auto truncate font-mono text-xs text-ink-3'>
                                        {shortPath(wt.path)}
                                    </span>
                                </li>
                            ))}
                            {(data.worktrees ?? []).length === 0 && (
                                <li className='py-1.5 text-sm text-ink-3'>None yet.</li>
                            )}
                        </ul>
                    </div>
                </div>
            )}
        </div>
    );
}
