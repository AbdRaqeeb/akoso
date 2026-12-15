import { Link } from '@tanstack/react-router';
import { FolderGit2 } from 'lucide-react';
import { useMemo } from 'react';
import { Badge, cx, Empty, Skeleton } from '@/components/ui';
import { COLUMNS, RUN_ACTIVE, shortPath } from '@/lib/format';
import { useIssues, useProjects, useRuns } from '@/lib/hooks';
import { buildProblems } from '@/lib/problems';
import type { Project } from '@/lib/types';

/** A thin bar showing how a project's tasks split across the board's columns. */
export function StatusBar({ project, className }: { project: Project; className?: string }) {
    const total = COLUMNS.reduce((sum, c) => sum + (project.counts[c.status] ?? 0), 0);
    if (!total) return <div className={cx('h-1.5 rounded-full bg-sunken', className)} />;
    const fill: Record<string, string> = {
        idle: 'bg-line-strong',
        live: 'bg-live',
        merge: 'bg-merge',
        done: 'bg-done',
        wait: 'bg-wait',
        bad: 'bg-bad',
    };
    return (
        <div className={cx('flex h-1.5 gap-px overflow-hidden rounded-full bg-sunken', className)}>
            {COLUMNS.map((c) => {
                const n = project.counts[c.status] ?? 0;
                if (!n) return null;
                return (
                    <span
                        key={c.status}
                        className={fill[c.tone]}
                        style={{ width: `${(n / total) * 100}%` }}
                        title={`${c.label}: ${n}`}
                    />
                );
            })}
        </div>
    );
}

export function ProjectsPage() {
    const projects = useProjects();
    const issues = useIssues();
    const runs = useRuns();
    const problems = useMemo(() => buildProblems(issues.data ?? [], runs.data ?? []), [issues.data, runs.data]);

    return (
        <div className='mx-auto w-full max-w-4xl px-4 py-6 md:px-6 md:py-8'>
            <header className='mb-6'>
                <h1 className='text-[26px] font-semibold tracking-[-0.02em] text-ink'>Projects</h1>
                <p className='mt-1 text-sm text-ink-2'>
                    Add one by running <code className='font-mono text-[13px]'>alakoso init</code> inside its git repo.
                </p>
            </header>
            {projects.isLoading && <Skeleton className='h-40' />}
            {projects.data?.length === 0 && (
                <Empty icon={<FolderGit2 className='size-7' />} title='No projects yet'>
                    Run <code className='font-mono'>alakoso init</code> in a repo to register it.
                </Empty>
            )}
            <div className='grid gap-3 sm:grid-cols-2'>
                {(projects.data ?? []).map((project) => {
                    const open = COLUMNS.filter((c) => c.status !== 'done').reduce(
                        (sum, c) => sum + (project.counts[c.status] ?? 0),
                        0
                    );
                    const done = project.counts.done ?? 0;
                    const busy = (runs.data ?? []).filter(
                        (r) => r.project === project.name && RUN_ACTIVE.has(r.state)
                    ).length;
                    const stuck = problems.filter((p) => p.project === project.name).length;
                    return (
                        <Link
                            key={project.name}
                            to='/projects/$name'
                            params={{ name: project.name }}
                            className='block rounded-2xl border border-line bg-surface p-5 hover:border-line-strong'
                        >
                            <div className='flex items-center gap-2'>
                                <h2 className='truncate text-[15px] font-semibold text-ink'>{project.name}</h2>
                                {project.mode === 'track' && <Badge>tracked</Badge>}
                                {!project.exists && <Badge tone='bad'>folder missing</Badge>}
                                <span className='ml-auto flex gap-1.5'>
                                    {busy > 0 && <Badge tone='live'>{busy} running</Badge>}
                                    {stuck > 0 && <Badge tone='wait'>{stuck} need you</Badge>}
                                </span>
                            </div>
                            <p className='mt-1 truncate font-mono text-xs text-ink-3'>{shortPath(project.path)}</p>
                            <StatusBar project={project} className='mt-4' />
                            <p className='tnum mt-2 text-[13px] text-ink-2'>
                                {open} open · {done} done
                            </p>
                        </Link>
                    );
                })}
            </div>
        </div>
    );
}
