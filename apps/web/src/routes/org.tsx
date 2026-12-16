/** Organization page (T34): agents grouped by manager with status and current task. */

import { Bot, ChevronDown, ChevronRight, Network, Target } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Badge, cx, Empty, Field, Select, Skeleton } from '@/components/ui';
import { useOrg, usePortfolios, useProjects } from '@/lib/hooks';
import { ORG_STATUS_LABEL, orgStatusTone, orgTaskPath } from '@/lib/org';
import type { OrgNode } from '@/lib/types';

function StatusDot({ status }: { status: OrgNode['status'] }) {
    return (
        <span
            aria-hidden
            className={cx(
                'size-2 shrink-0 rounded-full',
                status === 'working'
                    ? 'bg-live [animation:sector-pulse_1.8s_ease-in-out_infinite]'
                    : status === 'paused'
                      ? 'bg-wait'
                      : 'bg-line-strong'
            )}
        />
    );
}

function OrgBranch({
    node,
    depth,
    collapsed,
    toggle,
}: {
    node: OrgNode;
    depth: number;
    collapsed: Set<string>;
    toggle: (key: string) => void;
}) {
    const hasChildren = node.children.length > 0;
    const isCollapsed = collapsed.has(node.key);
    const task = node.currentTask;
    return (
        <li className='min-w-0'>
            <div
                className={cx(
                    'min-w-0 rounded-2xl border border-line bg-surface p-3 sm:p-4',
                    depth > 0 && 'ml-2 sm:ml-5'
                )}
            >
                <div className='flex min-w-0 flex-wrap items-center gap-2'>
                    {hasChildren ? (
                        <button
                            type='button'
                            aria-label={isCollapsed ? `Expand ${node.name}` : `Collapse ${node.name}`}
                            aria-expanded={!isCollapsed}
                            onClick={() => toggle(node.key)}
                            className='inline-flex size-6 shrink-0 items-center justify-center rounded-md text-ink-3 hover:bg-sunken hover:text-ink'
                        >
                            {isCollapsed ? <ChevronRight className='size-4' /> : <ChevronDown className='size-4' />}
                        </button>
                    ) : (
                        <Bot className='size-4 shrink-0 text-ink-3' aria-hidden />
                    )}
                    <span className='min-w-0 truncate font-mono text-sm font-semibold text-ink'>{node.name}</span>
                    <Badge tone={orgStatusTone(node.status)}>
                        <StatusDot status={node.status} />
                        {ORG_STATUS_LABEL[node.status]}
                    </Badge>
                    <Badge>{node.role}</Badge>
                    <Badge>{node.project}</Badge>
                    <span className='ml-auto min-w-0 truncate text-xs text-ink-3'>
                        {node.runner}
                        {node.model ? ` · ${node.model}` : ''}
                    </span>
                </div>
                <div className='mt-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px] text-ink-2'>
                    {task ? (
                        <a
                            href={orgTaskPath(task)}
                            className='inline-flex min-w-0 items-center gap-1.5 font-medium text-accent hover:underline'
                        >
                            <Target className='size-3.5 shrink-0' />
                            <span className='min-w-0 truncate'>
                                {task.key} · {task.title}
                            </span>
                            <span className='shrink-0 text-xs text-ink-3'>({task.status})</span>
                        </a>
                    ) : (
                        <span className='text-ink-3'>No current task</span>
                    )}
                    {node.manager && (
                        <span className='text-xs text-ink-3'>
                            manager{' '}
                            <span className='font-mono'>
                                {node.manager.project === node.project
                                    ? node.manager.name
                                    : `${node.manager.project}/${node.manager.name}`}
                            </span>
                        </span>
                    )}
                    <span className='tnum text-xs text-ink-3'>
                        {node.openAssignedIssues} open issue{node.openAssignedIssues === 1 ? '' : 's'}
                    </span>
                </div>
            </div>
            {hasChildren && !isCollapsed && (
                <ul className={cx('mt-2 space-y-2', depth < 6 && 'border-l border-line pl-1 sm:pl-2')}>
                    {node.children.map((child) => (
                        <OrgBranch
                            key={child.key}
                            node={child}
                            depth={depth + 1}
                            collapsed={collapsed}
                            toggle={toggle}
                        />
                    ))}
                </ul>
            )}
        </li>
    );
}

export function OrgPage() {
    const [portfolio, setPortfolio] = useState('');
    const [project, setProject] = useState('');
    const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
    const portfolios = usePortfolios();
    const projects = useProjects();
    const query = useOrg({
        ...(portfolio ? { portfolio } : {}),
        ...(project ? { project } : {}),
    });
    const roots = useMemo(() => query.data?.roots ?? [], [query.data]);
    const counts = query.data?.counts;
    const recent = useMemo(
        () => [...(query.data?.agents ?? [])].sort((a, b) => b.openAssignedIssues - a.openAssignedIssues),
        [query.data]
    );
    const toggle = (key: string) => {
        setCollapsed((current) => {
            const next = new Set(current);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    };

    return (
        <div className='mx-auto w-full max-w-4xl px-4 py-6 md:px-6 md:py-8'>
            <header className='mb-5'>
                <h1 className='flex items-center gap-2 text-[26px] font-semibold tracking-[-0.02em] text-ink'>
                    <Network className='size-6 text-ink-3' aria-hidden />
                    Organization
                </h1>
                <p className='mt-1 text-sm text-ink-2'>
                    Agents across your visible projects, grouped by manager, with their status and current task.
                </p>
            </header>

            <div className='mb-5 grid gap-3 sm:grid-cols-2'>
                <Field label='Portfolio'>
                    <Select
                        value={portfolio}
                        onChange={(value) => {
                            setPortfolio(value);
                            setProject('');
                        }}
                        aria-label='Filter by portfolio'
                        className='h-9'
                    >
                        <option value=''>All portfolios</option>
                        {(portfolios.data ?? []).map((item) => (
                            <option key={item.id} value={item.id}>
                                {item.name}
                            </option>
                        ))}
                    </Select>
                </Field>
                <Field label='Project'>
                    <Select
                        value={project}
                        onChange={(value) => {
                            setProject(value);
                            setPortfolio('');
                        }}
                        aria-label='Filter by project'
                        className='h-9'
                    >
                        <option value=''>All projects</option>
                        {(projects.data ?? []).map((item) => (
                            <option key={item.name} value={item.name}>
                                {item.name}
                            </option>
                        ))}
                    </Select>
                </Field>
            </div>

            {query.isLoading && <Skeleton className='h-52' />}
            {query.error && (
                <p className='rounded-2xl border border-line bg-surface px-5 py-4 text-sm text-bad'>
                    Could not load the org chart: {query.error.message}
                </p>
            )}
            {query.data && (
                <>
                    <section aria-label='Summary' className='mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4'>
                        {[
                            ['Agents', counts?.total ?? 0],
                            ['Working', counts?.working ?? 0],
                            ['Idle', counts?.idle ?? 0],
                            ['Paused', counts?.paused ?? 0],
                        ].map(([label, value]) => (
                            <div key={String(label)} className='rounded-2xl border border-line bg-surface px-4 py-3'>
                                <p className='text-xs text-ink-3'>{label}</p>
                                <p className='tnum mt-1 text-xl font-semibold text-ink'>{value}</p>
                            </div>
                        ))}
                    </section>

                    {roots.length === 0 ? (
                        <Empty icon={<Network className='size-7' />} title='No agents here yet'>
                            Add agent files under <code className='font-mono'>.akoso/agents</code> and run{' '}
                            <code className='font-mono'>akoso sync</code> to see your org chart.
                        </Empty>
                    ) : (
                        <ul className='space-y-3'>
                            {roots.map((node) => (
                                <OrgBranch key={node.key} node={node} depth={0} collapsed={collapsed} toggle={toggle} />
                            ))}
                        </ul>
                    )}

                    {recent.length > 0 && (
                        <section className='mt-8' aria-label='Agent load'>
                            <h2 className='mb-2 text-[15px] font-semibold text-ink'>Open assigned issues</h2>
                            <ul className='divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface'>
                                {recent.map((agent) => (
                                    <li
                                        key={agent.key}
                                        className='flex flex-wrap items-center gap-2 px-4 py-2.5 text-[13px]'
                                    >
                                        <span className='font-mono font-medium text-ink'>{agent.name}</span>
                                        <span className='text-ink-3'>{agent.project}</span>
                                        <span className='min-w-0 truncate text-ink-2'>
                                            {agent.currentTask ? agent.currentTask.title : 'Idle'}
                                        </span>
                                        <span className='tnum ml-auto text-ink-3'>
                                            {agent.openAssignedIssues} open issue
                                            {agent.openAssignedIssues === 1 ? '' : 's'}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        </section>
                    )}
                </>
            )}
        </div>
    );
}
