import { useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { CircleCheck, History, KanbanSquare } from 'lucide-react';
import { AgentsTab } from '@/components/agents';
import { ChatPage } from '@/components/chat';
import { MembersTab } from '@/components/members';
import { PluginPanels } from '@/components/plugins';
import { PreviewCard } from '@/components/preview';
import { ProblemCard } from '@/components/problems';
import { SessionsSection } from '@/components/sessions';
import { Badge, cx, Empty, PipelineBar, Skeleton } from '@/components/ui';
import { COLUMNS, RUN_ACTIVE, RUN_STATE_LABEL, relativeTime, shortPath } from '@/lib/format';
import { useProblems, useProjectPermissions, useProjects, useRuns } from '@/lib/hooks';
import { cardHref, money, pipelineOf, runTone } from '@/lib/run-view';
import type { Run } from '@/lib/types';
import { GitPage } from './git';
import { StatusBar } from './projects';
import { SettingsPage } from './settings';

export const PROJECT_TABS = ['overview', 'chat', 'runs', 'git', 'agents', 'members', 'settings'] as const;
export type ProjectTab = (typeof PROJECT_TABS)[number];
export interface ProjectSearch {
    tab?: ProjectTab;
}

const TAB_LABEL: Record<ProjectTab, string> = {
    overview: 'Overview',
    chat: 'Chat',
    runs: 'Runs',
    git: 'Git',
    agents: 'Agents',
    members: 'Members',
    settings: 'Settings',
};

function RunRow({ run }: { run: Run }) {
    const heartbeat = run.kind === 'heartbeat';
    const body = (
        <>
            <div className='flex items-center gap-2'>
                <Badge tone={runTone(run.state)}>{RUN_STATE_LABEL[run.state] ?? run.state}</Badge>
                <span className='font-mono text-[13px] text-ink'>
                    {heartbeat ? `heartbeat · ${run.agent ?? 'agent'}` : run.task}
                </span>
                <span className='truncate text-[13px] text-ink-2'>
                    {String(run.data.title ?? '')}
                    {run.step && (RUN_ACTIVE.has(run.state) || heartbeat) ? ` · ${run.step}` : ''}
                </span>
                <span className='tnum ml-auto shrink-0 text-xs text-ink-3'>
                    {money(run.costUsd)} · {relativeTime(run.updatedAt)}
                </span>
            </div>
            {RUN_ACTIVE.has(run.state) && <PipelineBar className='mt-2' run={pipelineOf(run)} />}
        </>
    );
    return heartbeat ? (
        <div className='block px-5 py-3'>{body}</div>
    ) : (
        <a href={cardHref(run.project, run.task)} className='block px-5 py-3 hover:bg-sunken/60'>
            {body}
        </a>
    );
}

function OverviewTab({ name }: { name: string }) {
    const projects = useProjects();
    const runs = useRuns();
    const project = projects.data?.find((p) => p.name === name);
    const problems = useProblems(name).data ?? [];
    const mine = (runs.data ?? []).filter((r) => r.project === name);
    const active = mine.filter((r) => RUN_ACTIVE.has(r.state));
    const recent = mine.filter((r) => !RUN_ACTIVE.has(r.state)).slice(0, 8);
    if (!project) return <Skeleton className='h-40' />;

    return (
        <div className='space-y-8'>
            <section aria-label='Tasks' className='rounded-2xl border border-line bg-surface p-5'>
                <StatusBar project={project} />
                <div className='mt-4 grid grid-cols-3 gap-3 sm:grid-cols-6'>
                    {COLUMNS.map((c) => (
                        <a
                            key={c.status}
                            href={`/?project=${encodeURIComponent(name)}`}
                            className='rounded-xl px-2 py-1.5 hover:bg-sunken'
                            title={c.hint}
                        >
                            <div className='tnum text-xl font-semibold text-ink'>{project.counts[c.status] ?? 0}</div>
                            <div className='text-xs text-ink-3'>{c.label}</div>
                        </a>
                    ))}
                </div>
            </section>

            <PreviewCard project={name} />

            <section>
                <h2 className='mb-3 text-[15px] font-semibold text-ink'>Needs you</h2>
                {problems.length ? (
                    <div className='rounded-2xl border border-line bg-surface'>
                        {problems.map((p) => (
                            <ProblemCard key={p.id} problem={p} />
                        ))}
                    </div>
                ) : (
                    <div className='flex items-center gap-3 rounded-2xl border border-line bg-surface px-5 py-4 text-sm text-ink-2'>
                        <CircleCheck className='size-5 text-done' />
                        Nothing is waiting on you here.
                    </div>
                )}
            </section>

            <section>
                <h2 className='mb-3 text-[15px] font-semibold text-ink'>Running now</h2>
                {active.length ? (
                    <div className='divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface'>
                        {active.map((run) => (
                            <RunRow key={run.id} run={run} />
                        ))}
                    </div>
                ) : (
                    <p className='text-sm text-ink-3'>No agents are working on this project right now.</p>
                )}
            </section>

            <SessionsSection project={name} />

            <PluginPanels placement='project' project={name} />

            {recent.length > 0 && (
                <section>
                    <h2 className='mb-3 text-[15px] font-semibold text-ink'>Recent runs</h2>
                    <div className='divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface'>
                        {recent.map((run) => (
                            <RunRow key={run.id} run={run} />
                        ))}
                    </div>
                </section>
            )}
        </div>
    );
}

function RunsTab({ name }: { name: string }) {
    const runs = useRuns();
    const mine = (runs.data ?? []).filter((r) => r.project === name);
    if (runs.isLoading) return <Skeleton className='h-40' />;
    if (!mine.length)
        return (
            <Empty icon={<History className='size-7' />} title='No runs yet'>
                Runs appear here when an agent picks up a task.
            </Empty>
        );
    const total = mine.reduce((sum, r) => sum + (r.costUsd || 0), 0);
    return (
        <div>
            <p className='tnum mb-3 text-sm text-ink-2'>
                {mine.length} runs · {money(total)} spent
            </p>
            <div className='divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface'>
                {mine.map((run) => (
                    <RunRow key={run.id} run={run} />
                ))}
            </div>
        </div>
    );
}

export function ProjectPage() {
    const { name } = useParams({ strict: false }) as { name: string };
    const search = useSearch({ strict: false }) as ProjectSearch;
    const navigate = useNavigate();
    const projects = useProjects();
    const project = projects.data?.find((p) => p.name === name);
    const access = useProjectPermissions(name);
    const tab: ProjectTab = search.tab ?? 'overview';
    const tabs = PROJECT_TABS.filter((t) => t !== 'settings' || access.loading || access.can('settings'));

    if (projects.data && !project) {
        return (
            <div className='mx-auto w-full max-w-3xl px-4 py-16 text-center'>
                <h1 className='text-xl font-semibold text-ink'>No project called “{name}”</h1>
                <a href='/projects' className='mt-4 inline-block text-sm font-medium text-accent hover:underline'>
                    All projects
                </a>
            </div>
        );
    }

    return (
        <div>
            <div className='mx-auto w-full max-w-3xl px-4 pt-6 md:px-6 md:pt-8'>
                <header className='flex flex-wrap items-center gap-3'>
                    <div className='min-w-0'>
                        <h1 className='truncate text-[26px] font-semibold tracking-[-0.02em] text-ink'>{name}</h1>
                        {project && (
                            <p className='mt-0.5 truncate font-mono text-xs text-ink-3'>{shortPath(project.path)}</p>
                        )}
                    </div>
                    <a
                        href={`/?project=${encodeURIComponent(name)}`}
                        className='ml-auto inline-flex h-9 items-center gap-2 rounded-[10px] bg-accent px-3.5 text-sm font-medium text-accent-ink'
                    >
                        <KanbanSquare className='size-4' />
                        Open board
                    </a>
                </header>
                <nav
                    className='mt-5 flex gap-1 overflow-x-auto border-b border-line [scrollbar-width:none]'
                    aria-label='Project sections'
                >
                    {tabs.map((t) => (
                        <button
                            key={t}
                            type='button'
                            aria-current={t === tab ? 'page' : undefined}
                            onClick={() =>
                                void navigate({
                                    to: '/projects/$name',
                                    params: { name },
                                    search: t === 'overview' ? {} : { tab: t },
                                })
                            }
                            className={cx(
                                '-mb-px shrink-0 border-b-2 px-3 py-2 text-sm whitespace-nowrap',
                                t === tab
                                    ? 'border-accent font-medium text-ink'
                                    : 'border-transparent text-ink-3 hover:text-ink'
                            )}
                        >
                            {TAB_LABEL[t]}
                        </button>
                    ))}
                </nav>
            </div>
            {tab === 'git' ? (
                <GitPage project={name} />
            ) : tab === 'chat' ? (
                <ChatPage project={name} />
            ) : tab === 'settings' ? (
                access.loading ? (
                    <div className='mx-auto w-full max-w-3xl px-4 py-6 md:px-6'>
                        <Skeleton className='h-40' />
                    </div>
                ) : access.can('settings') ? (
                    <SettingsPage project={name} />
                ) : (
                    <div className='mx-auto w-full max-w-3xl px-4 py-6 md:px-6'>
                        <p className='rounded-2xl border border-line bg-surface px-5 py-4 text-sm text-ink-2'>
                            Only project owners can change settings.
                        </p>
                    </div>
                )
            ) : tab === 'agents' ? (
                <div className='mx-auto w-full max-w-3xl px-4 py-6 md:px-6'>
                    <AgentsTab project={name} />
                </div>
            ) : tab === 'members' ? (
                <div className='mx-auto w-full max-w-3xl px-4 py-6 md:px-6'>
                    <MembersTab project={name} />
                </div>
            ) : (
                <div className='mx-auto w-full max-w-3xl px-4 py-6 md:px-6'>
                    {tab === 'runs' ? <RunsTab name={name} /> : <OverviewTab name={name} />}
                </div>
            )}
        </div>
    );
}
