/** Portfolio pages: combined list, overview (mission, budget, org chart, projects) and combined board. */

import {
    type CollisionDetection,
    closestCorners,
    DndContext,
    type DragEndEvent,
    type DragOverEvent,
    DragOverlay,
    type DragStartEvent,
    PointerSensor,
    pointerWithin,
    TouchSensor,
    useDroppable,
    useSensor,
    useSensors,
} from '@dnd-kit/core';
import { arrayMove, SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import {
    ArrowLeft,
    Bot,
    CircleCheck,
    Coins,
    FolderGit2,
    Layers,
    Pencil,
    Plus,
    Search,
    Target,
    Trash2,
    Users,
    X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { IssueSheet } from '@/components/issue-sheet';
import { NewIssueDialog } from '@/components/new-issue';
import { ProblemCard } from '@/components/problems';
import {
    Badge,
    Button,
    Chip,
    cx,
    Dialog,
    Empty,
    Field,
    IconButton,
    Input,
    Select,
    Skeleton,
    Textarea,
} from '@/components/ui';
import {
    BUDGET_STATE_LABEL,
    budgetBarClass,
    budgetBarPercent,
    budgetPercentText,
    budgetStateTone,
} from '@/lib/budgets';
import { formatUsd } from '@/lib/costs';
import { COLUMNS, RUN_ACTIVE, RUN_STATE_LABEL, relativeTime } from '@/lib/format';
import { GOAL_STATUS_LABEL, GOAL_STATUS_TONE, progressLabel } from '@/lib/goals';
import {
    keys,
    useAssignPortfolioProject,
    useCreatePortfolio,
    useDeletePortfolio,
    useIssues,
    useMe,
    useMoveIssue,
    usePortfolio,
    usePortfolioBoard,
    usePortfolios,
    useProjectPermissionsMap,
    useProjects,
    useRuns,
    useUnassignPortfolioProject,
    useUpdatePortfolio,
} from '@/lib/hooks';
import { isInstanceAdmin } from '@/lib/permissions';
import { agentWorkLabel, flattenPortfolioGoals, type OrgNode, orgChartRoots, sortBoardIssues } from '@/lib/portfolios';
import type {
    Issue,
    IssueStatus,
    NewPortfolioInput,
    PortfolioDetail,
    PortfolioOrgAgent,
    PortfolioSummary,
    Run,
} from '@/lib/types';
import { Card } from './board';

export const PORTFOLIO_TABS = ['overview', 'board'] as const;
export type PortfolioTab = (typeof PORTFOLIO_TABS)[number];
export interface PortfolioSearch {
    tab?: PortfolioTab;
}

function PortfolioFormDialog({
    open,
    onOpenChange,
    initial,
    saving,
    onSave,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    initial?: {
        name: string;
        description: string;
        missionTitle: string;
        missionBody: string;
    };
    saving: boolean;
    onSave: (input: NewPortfolioInput) => void;
}) {
    const [name, setName] = useState(initial?.name ?? '');
    const [description, setDescription] = useState(initial?.description ?? '');
    const [missionTitle, setMissionTitle] = useState(initial?.missionTitle ?? '');
    const [missionBody, setMissionBody] = useState(initial?.missionBody ?? '');
    const submit = () => {
        if (!name.trim()) return;
        onSave({
            name: name.trim(),
            description: description.trim(),
            ...(missionTitle.trim() ? { missionTitle: missionTitle.trim() } : {}),
            ...(missionBody.trim() ? { missionBody: missionBody.trim() } : {}),
        });
    };
    return (
        <Dialog
            open={open}
            onOpenChange={onOpenChange}
            title={initial ? 'Edit portfolio' : 'New portfolio'}
            description='A portfolio combines projects under one mission, budget and org chart.'
            footer={
                <>
                    <Button variant='ghost' onClick={() => onOpenChange(false)}>
                        Cancel
                    </Button>
                    <Button variant='primary' busy={saving} disabled={!name.trim()} onClick={submit}>
                        {initial ? 'Save portfolio' : 'Create portfolio'}
                    </Button>
                </>
            }
        >
            <form
                className='space-y-4'
                onSubmit={(event) => {
                    event.preventDefault();
                    submit();
                }}
            >
                <Field label='Name'>
                    <Input
                        autoFocus
                        value={name}
                        onChange={(event) => setName(event.target.value)}
                        placeholder='Mobile apps'
                    />
                </Field>
                <Field label='Description' hint='Optional'>
                    <Textarea rows={2} value={description} onChange={(event) => setDescription(event.target.value)} />
                </Field>
                <Field label='Mission title' hint='Optional; defaults to the portfolio name'>
                    <Input
                        value={missionTitle}
                        onChange={(event) => setMissionTitle(event.target.value)}
                        placeholder='Ship a reliable mobile experience'
                    />
                </Field>
                <Field label='Mission body' hint='Markdown; optional'>
                    <Textarea rows={3} value={missionBody} onChange={(event) => setMissionBody(event.target.value)} />
                </Field>
                <button type='submit' hidden />
            </form>
        </Dialog>
    );
}

function PortfolioCard({ item }: { item: PortfolioSummary }) {
    return (
        <Link
            to='/portfolios/$id'
            params={{ id: item.id }}
            className='block rounded-2xl border border-line bg-surface p-5 hover:border-line-strong'
        >
            <div className='flex items-center gap-2'>
                <h2 className='min-w-0 truncate text-[15px] font-semibold text-ink'>{item.name}</h2>
                {item.id === 'default' && <Badge>default</Badge>}
                <span className='tnum ml-auto shrink-0 text-xs text-ink-3'>
                    {item.projects.length} project{item.projects.length === 1 ? '' : 's'}
                </span>
            </div>
            {item.description && (
                <p className='mt-1 line-clamp-2 text-[13px] text-ink-2 [overflow-wrap:anywhere]'>{item.description}</p>
            )}
            <div className='mt-3 flex flex-wrap items-center gap-1.5'>
                {item.mission ? (
                    <Badge tone={GOAL_STATUS_TONE[item.mission.status]}>
                        <Target className='size-3' />
                        {item.mission.title}
                    </Badge>
                ) : (
                    <Badge>no mission yet</Badge>
                )}
                {item.counts.blocked > 0 && <Badge tone='wait'>{item.counts.blocked} blocked</Badge>}
            </div>
            <p className='tnum mt-3 text-[13px] text-ink-2'>
                {item.counts.open} open · {item.counts.inProgress} in progress · {item.counts.done} done
            </p>
        </Link>
    );
}

export function PortfoliosPage() {
    const portfolios = usePortfolios();
    const me = useMe();
    const create = useCreatePortfolio();
    const admin = isInstanceAdmin(me.data);
    const [creating, setCreating] = useState(false);
    return (
        <div className='mx-auto w-full max-w-4xl px-4 py-6 md:px-6 md:py-8'>
            <header className='mb-6 flex flex-wrap items-start gap-3'>
                <div className='min-w-0 flex-1'>
                    <h1 className='text-[26px] font-semibold tracking-[-0.02em] text-ink'>Portfolios</h1>
                    <p className='mt-1 text-sm text-ink-2'>
                        Groups of projects with their own mission, budget, org chart and combined board.
                    </p>
                </div>
                {admin && (
                    <Button variant='primary' icon={<Plus className='size-4' />} onClick={() => setCreating(true)}>
                        New portfolio
                    </Button>
                )}
            </header>
            {portfolios.isLoading && <Skeleton className='h-40' />}
            {portfolios.error && (
                <p className='rounded-2xl border border-line bg-surface px-5 py-4 text-sm text-bad'>
                    Could not load portfolios: {portfolios.error.message}
                </p>
            )}
            {portfolios.data?.length === 0 && (
                <Empty icon={<Layers className='size-7' />} title='No portfolios yet'>
                    {admin
                        ? 'Create a portfolio to group projects under one mission.'
                        : 'You do not have access to any projects in a portfolio yet.'}
                </Empty>
            )}
            <div className='grid gap-3 sm:grid-cols-2'>
                {(portfolios.data ?? []).map((item) => (
                    <PortfolioCard key={item.id} item={item} />
                ))}
            </div>
            {admin && creating && (
                <PortfolioFormDialog
                    key='new-portfolio'
                    open
                    onOpenChange={(open) => !open && setCreating(false)}
                    saving={create.isPending}
                    onSave={(input) =>
                        create.mutate(input, {
                            onSuccess: () => setCreating(false),
                        })
                    }
                />
            )}
        </div>
    );
}

function MasteryGoals({ detail }: { detail: PortfolioDetail }) {
    const flat = flattenPortfolioGoals(detail.goalTree);
    if (!detail.missionGoal) {
        return (
            <p className='rounded-2xl border border-line bg-surface px-5 py-4 text-sm text-ink-3'>
                No mission goal yet. Add one in the portfolio settings.
            </p>
        );
    }
    return (
        <div className='rounded-2xl border border-line bg-surface p-4 sm:p-5'>
            {flat.length === 0 ? (
                <p className='text-sm text-ink-3'>No mission goal yet.</p>
            ) : (
                <ul className='space-y-2'>
                    {flat.map(({ node, depth }) => (
                        <li key={node.id} style={{ marginLeft: `${depth * 12}px` }} className='min-w-0'>
                            <div className='flex flex-wrap items-center gap-2'>
                                <Target className='size-3.5 shrink-0 text-ink-3' />
                                <span className='font-mono text-xs text-ink-3'>#{node.id}</span>
                                <span className='min-w-0 text-sm font-medium text-ink [overflow-wrap:anywhere]'>
                                    {node.title}
                                </span>
                                <Badge tone={GOAL_STATUS_TONE[node.status]}>{GOAL_STATUS_LABEL[node.status]}</Badge>
                                {node.project ? <Badge>{node.project}</Badge> : <Badge>mission</Badge>}
                                <span className='tnum ml-auto shrink-0 text-xs text-ink-3'>
                                    {progressLabel(node.progress)}
                                </span>
                            </div>
                            <div className='mt-1 ml-5 h-1.5 overflow-hidden rounded-full bg-sunken'>
                                <div
                                    className='h-full rounded-full bg-done'
                                    style={{ width: `${node.progress.percent}%` }}
                                />
                            </div>
                            {depth === 0 && node.body.trim() && (
                                <p className='mt-1 ml-5 line-clamp-3 text-[13px] text-ink-2 [overflow-wrap:anywhere]'>
                                    {node.body.trim()}
                                </p>
                            )}
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

function OrgAgentRow({ node, depth }: { node: OrgNode; depth: number }) {
    const agent: PortfolioOrgAgent = node.agent;
    return (
        <li>
            <div className={cx('rounded-xl border border-line bg-surface p-3', depth > 0 && 'ml-3 sm:ml-5')}>
                <div className='flex flex-wrap items-center gap-2'>
                    <Bot className='size-4 shrink-0 text-ink-3' />
                    <span className='min-w-0 truncate font-mono text-sm font-semibold text-ink'>{agent.name}</span>
                    <Badge>{agent.role}</Badge>
                    <Badge tone='idle'>{agent.project}</Badge>
                    {agent.paused && <Badge tone='wait'>paused</Badge>}
                    {agent.running && <Badge tone='live'>running</Badge>}
                    <span className='ml-auto text-xs text-ink-3'>
                        {agent.runner}
                        {agent.model ? ` · ${agent.model}` : ''}
                    </span>
                </div>
                <div className='mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-ink-2'>
                    <span className='truncate'>{agentWorkLabel(agent)}</span>
                    {agent.manager && (
                        <span className='text-xs text-ink-3'>
                            manager <span className='font-mono'>{agent.manager}</span>
                        </span>
                    )}
                    <span className='tnum text-xs text-ink-3'>{agent.assignedOpenIssues} open assigned</span>
                </div>
            </div>
            {node.children.length > 0 && (
                <ul className='mt-2 space-y-2'>
                    {node.children.map((child) => (
                        <OrgAgentRow key={child.key} node={child} depth={depth + 1} />
                    ))}
                </ul>
            )}
        </li>
    );
}

function RunLinkRow({ run }: { run: Run }) {
    return (
        <Link
            to='/'
            search={{ project: run.project, issue: run.task }}
            className='block px-4 py-2.5 hover:bg-sunken/60'
        >
            <div className='flex flex-wrap items-center gap-2'>
                <Badge tone={RUN_ACTIVE.has(run.state) ? 'live' : 'idle'}>
                    {RUN_STATE_LABEL[run.state] ?? run.state}
                </Badge>
                <span className='font-mono text-[13px] text-ink-3'>
                    {run.project} · {run.kind === 'heartbeat' ? `heartbeat · ${run.agent ?? 'agent'}` : run.task}
                </span>
                <span className='min-w-0 truncate text-[13px] text-ink-2'>{String(run.data.title ?? '')}</span>
                <span className='tnum ml-auto text-xs text-ink-3'>{relativeTime(run.updatedAt)}</span>
            </div>
        </Link>
    );
}

function PortfolioOverview({ detail }: { detail: PortfolioDetail }) {
    const me = useMe();
    const admin = isInstanceAdmin(me.data);
    const projectsQuery = useProjects();
    const assign = useAssignPortfolioProject();
    const unassign = useUnassignPortfolioProject();
    const [adding, setAdding] = useState('');
    const memberNames = new Set(detail.projects.map((project) => project.name));
    const available = (projectsQuery.data ?? [])
        .map((project) => project.name)
        .filter((name) => !memberNames.has(name));
    const roots = useMemo(() => orgChartRoots(detail.orgChart), [detail.orgChart]);
    const budget = detail.budgetStatus;
    const stats = [
        ['Projects', String(detail.projects.length)],
        ['Open', String(detail.counts.open)],
        ['In progress', String(detail.counts.inProgress)],
        ['Blocked', String(detail.counts.blocked)],
        ['Done', String(detail.counts.done)],
        ['Running', String(detail.activeRuns.length)],
    ] as const;
    return (
        <div className='space-y-8'>
            <section aria-label='Summary' className='grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6'>
                {stats.map(([label, value]) => (
                    <div key={label} className='rounded-2xl border border-line bg-surface px-3 py-3'>
                        <p className='text-xs text-ink-3'>{label}</p>
                        <p className='tnum mt-1 text-xl font-semibold text-ink'>{value}</p>
                    </div>
                ))}
            </section>

            <section>
                <h2 className='mb-3 text-[15px] font-semibold text-ink'>Mission</h2>
                <MasteryGoals detail={detail} />
            </section>

            <section>
                <h2 className='mb-3 text-[15px] font-semibold text-ink'>Budget</h2>
                {budget ? (
                    <div className='rounded-2xl border border-line bg-surface p-4 sm:p-5'>
                        <div className='flex flex-wrap items-center gap-2'>
                            <Badge tone={budget.enabled ? budgetStateTone(budget.state) : 'idle'}>
                                {budget.enabled ? BUDGET_STATE_LABEL[budget.state] : 'Disabled'}
                            </Badge>
                            <span className='tnum text-sm text-ink'>
                                {formatUsd(budget.spendUsd)} / {formatUsd(budget.capUsd)}
                            </span>
                            <span className='tnum ml-auto text-xs text-ink-3'>{budget.period}</span>
                        </div>
                        <div className='mt-2 h-2 overflow-hidden rounded-full bg-sunken'>
                            <div
                                className={cx(
                                    'h-full rounded-full',
                                    budget.enabled ? budgetBarClass(budget.state) : 'bg-line-strong'
                                )}
                                style={{ width: `${budgetBarPercent(budget.percent)}%` }}
                            />
                        </div>
                        <p className='tnum mt-1.5 text-xs text-ink-3'>
                            {budgetPercentText(budget.percent)} used · {budget.tokensTotal.toLocaleString()} tokens
                        </p>
                    </div>
                ) : (
                    <p className='rounded-2xl border border-line bg-surface px-5 py-4 text-sm text-ink-3'>
                        No monthly cap for this portfolio yet.
                        {admin && (
                            <>
                                {' '}
                                Set one on the{' '}
                                <a href='/costs' className='font-medium text-accent hover:underline'>
                                    Costs page
                                </a>{' '}
                                with target <code className='font-mono text-xs'>{detail.portfolio.id}</code>.
                            </>
                        )}
                    </p>
                )}
            </section>

            <section>
                <div className='mb-3 flex flex-wrap items-center gap-2'>
                    <h2 className='text-[15px] font-semibold text-ink'>Projects</h2>
                    <span className='tnum text-[13px] text-ink-3'>{detail.projects.length}</span>
                    {admin && detail.portfolio.id !== 'default' && available.length > 0 && (
                        <span className='ml-auto flex flex-wrap items-center gap-2'>
                            <Select
                                value={adding}
                                onChange={setAdding}
                                aria-label='Project to add'
                                className='h-8 w-auto text-xs'
                            >
                                <option value=''>Add project…</option>
                                {available.map((name) => (
                                    <option key={name} value={name}>
                                        {name}
                                    </option>
                                ))}
                            </Select>
                            <Button
                                size='sm'
                                busy={assign.isPending}
                                disabled={!adding}
                                onClick={() => {
                                    if (!adding) return;
                                    assign.mutate(
                                        { id: detail.portfolio.id, project: adding },
                                        { onSuccess: () => setAdding('') }
                                    );
                                }}
                            >
                                Add
                            </Button>
                        </span>
                    )}
                </div>
                {detail.projects.length === 0 ? (
                    <Empty icon={<FolderGit2 className='size-7' />} title='No projects in this portfolio yet' />
                ) : (
                    <div className='grid gap-3 sm:grid-cols-2'>
                        {detail.projects.map((project) => (
                            <div key={project.name} className='rounded-2xl border border-line bg-surface p-4'>
                                <div className='flex flex-wrap items-center gap-2'>
                                    <Link
                                        to='/projects/$name'
                                        params={{ name: project.name }}
                                        className='min-w-0 truncate text-sm font-semibold text-ink hover:underline'
                                    >
                                        {project.name}
                                    </Link>
                                    {admin && detail.portfolio.id !== 'default' && (
                                        <Button
                                            size='sm'
                                            variant='ghost'
                                            className='ml-auto'
                                            busy={unassign.isPending}
                                            icon={<X className='size-3.5' />}
                                            onClick={() =>
                                                unassign.mutate({ id: detail.portfolio.id, project: project.name })
                                            }
                                        >
                                            Move to default
                                        </Button>
                                    )}
                                </div>
                                <p className='tnum mt-2 text-[13px] text-ink-2'>
                                    {project.counts.todo ?? 0} to do · {project.counts.in_progress ?? 0} in progress ·{' '}
                                    {project.counts.blocked ?? 0} blocked · {project.counts.done ?? 0} done
                                </p>
                            </div>
                        ))}
                    </div>
                )}
            </section>

            <section>
                <h2 className='mb-3 text-[15px] font-semibold text-ink'>Org chart</h2>
                {detail.orgChart.length === 0 ? (
                    <p className='rounded-2xl border border-line bg-surface px-5 py-4 text-sm text-ink-3'>
                        No agents in this portfolio's projects yet.
                    </p>
                ) : (
                    <ul className='space-y-2'>
                        {roots.map((node) => (
                            <OrgAgentRow key={node.key} node={node} depth={0} />
                        ))}
                    </ul>
                )}
            </section>

            <section>
                <h2 className='mb-3 text-[15px] font-semibold text-ink'>Needs you</h2>
                {detail.problems.length ? (
                    <div className='rounded-2xl border border-line bg-surface'>
                        {detail.problems.map((problem) => (
                            <ProblemCard key={problem.id} problem={problem} />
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
                {detail.activeRuns.length ? (
                    <div className='divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface'>
                        {detail.activeRuns.map((run) => (
                            <RunLinkRow key={run.id} run={run} />
                        ))}
                    </div>
                ) : (
                    <p className='text-sm text-ink-3'>No agents are working right now.</p>
                )}
            </section>

            <section>
                <h2 className='mb-3 text-[15px] font-semibold text-ink'>This month</h2>
                <div className='flex flex-wrap items-center gap-3 rounded-2xl border border-line bg-surface px-5 py-4 text-sm text-ink-2'>
                    <Coins className='size-5 text-ink-3' />
                    <span className='tnum text-ink'>{formatUsd(detail.costs.spendUsd)}</span>
                    <span>in {detail.costs.period}</span>
                    <span className='tnum'>
                        · {detail.costs.tokensTotal.toLocaleString()} tokens · {detail.costs.runs} run
                        {detail.costs.runs === 1 ? '' : 's'}
                    </span>
                </div>
            </section>

            {detail.activity.length > 0 && (
                <section>
                    <h2 className='mb-3 text-[15px] font-semibold text-ink'>Recent activity</h2>
                    <ul className='divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface'>
                        {detail.activity.slice(0, 10).map((item) => (
                            <li key={item.id} className='px-4 py-2.5 text-[13px]'>
                                <div className='flex flex-wrap items-center gap-2'>
                                    <span className='font-mono text-xs text-ink-3'>{item.project ?? 'portfolio'}</span>
                                    <span className='min-w-0 text-ink-2 [overflow-wrap:anywhere]'>{item.message}</span>
                                    <span className='ml-auto shrink-0 text-xs text-ink-3'>{relativeTime(item.ts)}</span>
                                </div>
                            </li>
                        ))}
                    </ul>
                </section>
            )}
        </div>
    );
}

const SEP = '\t';
const idOf = (issue: Pick<Issue, 'project' | 'key'>) => `${issue.project}${SEP}${issue.key}`;
const parseId = (id: string) => {
    const [project = '', key = ''] = id.split(SEP);
    return { project, key };
};
const DONE_LIMIT = 25;
const COLUMN_IDS = new Set<string>(COLUMNS.map((column) => column.status));
type Columns = Record<IssueStatus, string[]>;

const dropTarget: CollisionDetection = (args) => {
    const hits = pointerWithin(args);
    if (hits.length) {
        const card = hits.find((hit) => !COLUMN_IDS.has(String(hit.id)));
        return [card ?? (hits[0] as (typeof hits)[number])];
    }
    return closestCorners(args);
};

function buildColumns(issues: Issue[]): Columns {
    const cols = Object.fromEntries(COLUMNS.map((column) => [column.status, [] as string[]])) as unknown as Columns;
    cols.cancelled = [];
    for (const issue of sortBoardIssues(issues)) cols[issue.status].push(idOf(issue));
    const byId = new Map(issues.map((issue) => [idOf(issue), issue]));
    cols.done.sort((a, b) => (byId.get(b)?.closedAt ?? '').localeCompare(byId.get(a)?.closedAt ?? ''));
    return cols;
}

function columnOf(cols: Columns, id: string): IssueStatus | undefined {
    if ((COLUMNS as { status: string }[]).some((column) => column.status === id)) return id as IssueStatus;
    return (Object.keys(cols) as IssueStatus[]).find((status) => cols[status].includes(id));
}

function columnOrder(issues: Issue[], project: string, status: IssueStatus): string[] {
    return issues
        .filter((issue) => issue.project === project && issue.status === status)
        .sort((a, b) => a.position - b.position || a.id - b.id)
        .map((issue) => issue.key);
}

function PortfolioBoardColumn({
    status,
    label,
    hint,
    ids,
    total,
    byId,
    latestRuns,
    canMove,
    onOpen,
    onAdd,
    more,
}: {
    status: IssueStatus;
    label: string;
    hint: string;
    ids: string[];
    total: number;
    byId: Map<string, Issue>;
    latestRuns: Map<string, Run>;
    canMove: (issue: Issue) => boolean;
    onOpen: (issue: Issue) => void;
    onAdd?: () => void;
    more?: () => void;
}) {
    const { setNodeRef, isOver } = useDroppable({ id: status });
    return (
        <section
            aria-label={`${label}: ${total}`}
            className={cx(
                'flex max-h-full w-[85vw] max-w-[320px] shrink-0 flex-col rounded-2xl border border-line bg-sunken/60 md:w-72',
                isOver && 'border-accent/50'
            )}
        >
            <div className='flex items-center gap-2 px-3 pt-3 pb-2' title={hint}>
                <h2 className='text-sm font-semibold text-ink'>{label}</h2>
                <span className='tnum text-sm text-ink-3'>{total}</span>
                {onAdd && (
                    <IconButton label={`New issue in ${label}`} className='ml-auto size-7' onClick={onAdd}>
                        <Plus className='size-4' />
                    </IconButton>
                )}
            </div>
            <SortableContext id={status} items={ids} strategy={verticalListSortingStrategy}>
                <div ref={setNodeRef} className='flex min-h-24 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2'>
                    {ids.map((id) => {
                        const issue = byId.get(id);
                        return issue ? (
                            <PortfolioSortableCard
                                key={id}
                                id={id}
                                issue={issue}
                                run={latestRuns.get(id)}
                                canMove={canMove(issue)}
                                onOpen={onOpen}
                            />
                        ) : null;
                    })}
                    {ids.length === 0 && <p className='px-2 py-6 text-center text-[13px] text-ink-3'>{hint}</p>}
                    {more && (
                        <button
                            type='button'
                            onClick={more}
                            className='rounded-lg py-2 text-[13px] text-accent hover:underline'
                        >
                            Show all {total}
                        </button>
                    )}
                </div>
            </SortableContext>
        </section>
    );
}

function PortfolioSortableCard({
    id,
    issue,
    run,
    canMove,
    onOpen,
}: {
    id: string;
    issue: Issue;
    run?: Run;
    canMove: boolean;
    onOpen: (issue: Issue) => void;
}) {
    const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id, disabled: !canMove });
    return (
        <div
            ref={setNodeRef}
            style={{ transform: CSS.Transform.toString(transform), transition }}
            className={cx(isDragging && 'opacity-40')}
            {...(canMove ? listeners : {})}
        >
            <Card issue={issue} run={run} showProject onOpen={() => onOpen(issue)} />
        </div>
    );
}

function PortfolioBoardView({ id, detail }: { id: string; detail: PortfolioDetail }) {
    const board = usePortfolioBoard(id);
    const runsQuery = useRuns();
    const issuesQuery = useIssues();
    const projects = detail.projects.map((project) => project.name);
    const access = useProjectPermissionsMap(projects);
    const editableNames = projects.filter((name) => access.can(name, 'edit_issue'));
    const move = useMoveIssue();
    const client = useQueryClient();
    const [projectFilter, setProjectFilter] = useState('');
    const [query, setQuery] = useState('');
    const [creating, setCreating] = useState<IssueStatus | null>(null);
    const [showAllDone, setShowAllDone] = useState(false);
    const [dragging, setDragging] = useState<string | null>(null);
    const [draft, setDraft] = useState<Columns | null>(null);
    const [openIssue, setOpenIssue] = useState<{ project: string; key: string } | null>(null);

    const issues = board.data?.issues ?? [];
    const visible = useMemo(() => {
        const text = query.trim().toLowerCase();
        return issues.filter(
            (issue) =>
                (!projectFilter || issue.project === projectFilter) &&
                (!text ||
                    issue.key.toLowerCase().includes(text) ||
                    issue.title.toLowerCase().includes(text) ||
                    issue.labels.some((label) => label.toLowerCase().includes(text)))
        );
    }, [issues, projectFilter, query]);
    const byId = useMemo(() => new Map(visible.map((issue) => [idOf(issue), issue])), [visible]);
    const latestRuns = useMemo(() => {
        const map = new Map<string, Run>();
        for (const run of runsQuery.data ?? []) {
            const key = `${run.project}${SEP}${run.task}`;
            if (!map.has(key)) map.set(key, run);
        }
        return map;
    }, [runsQuery.data]);
    const columns = draft ?? buildColumns(visible);
    const allProjectIssues = useMemo(
        () => (issuesQuery.data ?? []).filter((issue) => projects.includes(issue.project)),
        [issuesQuery.data, projects]
    );

    const sensors = useSensors(
        useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
        useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 6 } })
    );

    const onDragStart = (event: DragStartEvent) => {
        const issue = byId.get(String(event.active.id));
        if (!issue || !access.can(issue.project, 'move')) return;
        setDragging(String(event.active.id));
        setDraft(buildColumns(visible));
    };
    const onDragOver = (event: DragOverEvent) => {
        const over = event.over?.id;
        if (!draft || over === undefined) return;
        const currentId = String(event.active.id);
        const from = columnOf(draft, currentId);
        const to = columnOf(draft, String(over));
        if (!from || !to || from === to) return;
        const target = draft[to];
        const index = target.indexOf(String(over));
        setDraft({
            ...draft,
            [from]: draft[from].filter((item) => item !== currentId),
            [to]: [
                ...target.slice(0, index < 0 ? target.length : index),
                currentId,
                ...target.slice(index < 0 ? target.length : index),
            ],
        });
    };
    const onDragEnd = (event: DragEndEvent) => {
        const currentId = String(event.active.id);
        const current = draft;
        setDragging(null);
        setDraft(null);
        const issue = byId.get(currentId);
        if (!current || !issue || !event.over || !access.can(issue.project, 'move')) return;
        const to = columnOf(current, currentId);
        if (!to) return;
        let order = current[to];
        const overId = String(event.over.id);
        if (columnOf(current, overId) === to && overId !== to) {
            order = arrayMove(order, order.indexOf(currentId), order.indexOf(overId));
        }
        const changedStatus = to !== issue.status;
        const sameProject = order
            .map(parseId)
            .filter((item) => item.project === issue.project)
            .map((item) => item.key);
        const finalOrder = to === 'done' ? [] : sameProject;
        client.setQueryData(keys.portfolioBoard(id, JSON.stringify({})), (old: typeof board.data) => {
            if (!old) return old;
            return {
                ...old,
                issues: old.issues.map((item) => {
                    if (item.project !== issue.project) return item;
                    if (item.key === issue.key) return { ...item, status: to };
                    const at = finalOrder.indexOf(item.key);
                    if (at >= 0) return { ...item, position: at + 1 };
                    return item;
                }),
            };
        });
        if (!changedStatus && finalOrder.join() === columnOrder(visible, issue.project, to).join()) return;
        move.mutate({ project: issue.project, key: issue.key, status: to, changedStatus, order: finalOrder });
    };

    if (board.isLoading) {
        return (
            <div className='flex gap-3 p-4 md:p-6'>
                {COLUMNS.map((column) => (
                    <Skeleton key={column.status} className='h-80 w-72 shrink-0' />
                ))}
            </div>
        );
    }
    if (board.error) {
        return <div className='p-6 text-sm text-bad'>Could not load board: {board.error.message}</div>;
    }
    return (
        <div className='flex flex-col'>
            <div className='flex flex-wrap items-center gap-2 px-4 pb-3 md:px-6'>
                <div className='relative order-last w-full md:order-none md:ml-auto md:w-64'>
                    <Search className='pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3' />
                    <Input
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder='Filter by key, title or label'
                        className='pl-9'
                        aria-label='Filter issues'
                    />
                </div>
                {editableNames.length > 0 && (
                    <Button
                        variant='primary'
                        icon={<Plus className='size-4' />}
                        onClick={() => setCreating('todo')}
                        className='ml-auto md:ml-0'
                    >
                        New issue
                    </Button>
                )}
            </div>
            {projects.length > 1 && (
                <div className='flex gap-2 overflow-x-auto px-4 pb-3 [scrollbar-width:none] md:px-6'>
                    <Chip active={!projectFilter} onClick={() => setProjectFilter('')}>
                        All projects
                    </Chip>
                    {projects.map((name) => (
                        <Chip key={name} active={projectFilter === name} onClick={() => setProjectFilter(name)}>
                            {name}
                        </Chip>
                    ))}
                </div>
            )}
            {projects.length === 0 ? (
                <div className='p-4 md:p-6'>
                    <Empty icon={<Layers className='size-8' />} title='No projects in this portfolio yet'>
                        Assign projects from the Overview tab to see their issues here.
                    </Empty>
                </div>
            ) : (
                <DndContext
                    sensors={sensors}
                    collisionDetection={dropTarget}
                    onDragStart={onDragStart}
                    onDragOver={onDragOver}
                    onDragEnd={onDragEnd}
                    onDragCancel={() => {
                        setDragging(null);
                        setDraft(null);
                    }}
                >
                    <div className='board-scroll flex min-h-0 gap-3 overflow-x-auto px-4 pb-[calc(84px+env(safe-area-inset-bottom))] md:px-6 md:pb-6'>
                        {COLUMNS.map((column) => {
                            const ids = columns[column.status];
                            const limited = column.status === 'done' && !showAllDone ? ids.slice(0, DONE_LIMIT) : ids;
                            return (
                                <PortfolioBoardColumn
                                    key={column.status}
                                    status={column.status}
                                    label={column.label}
                                    hint={column.hint}
                                    ids={limited}
                                    total={ids.length}
                                    byId={byId}
                                    latestRuns={latestRuns}
                                    canMove={(issue) => access.can(issue.project, 'move')}
                                    onOpen={(issue) => setOpenIssue({ project: issue.project, key: issue.key })}
                                    onAdd={
                                        column.status === 'done' || editableNames.length === 0
                                            ? undefined
                                            : () => setCreating(column.status)
                                    }
                                    more={
                                        column.status === 'done' && ids.length > DONE_LIMIT && !showAllDone
                                            ? () => setShowAllDone(true)
                                            : undefined
                                    }
                                />
                            );
                        })}
                    </div>
                    <DragOverlay>
                        {dragging && byId.get(dragging) ? (
                            <Card
                                issue={byId.get(dragging) as Issue}
                                run={latestRuns.get(dragging)}
                                showProject
                                lifted
                            />
                        ) : null}
                    </DragOverlay>
                </DndContext>
            )}
            <NewIssueDialog
                open={creating !== null}
                status={creating ?? 'todo'}
                project={projectFilter || undefined}
                projects={editableNames}
                onOpenChange={(open) => !open && setCreating(null)}
            />
            <IssueSheet
                project={openIssue?.project}
                issueKey={openIssue?.key}
                onClose={() => setOpenIssue(null)}
                onOpen={(key) => setOpenIssue((prev) => (prev ? { ...prev, key } : null))}
            />
            {allProjectIssues.length === 0 && issues.length === 0 && projects.length > 0 && (
                <p className='px-6 pb-6 text-xs text-ink-3'>No issues yet in these projects.</p>
            )}
        </div>
    );
}

export function PortfolioPage() {
    const { id } = useParams({ strict: false }) as { id: string };
    const search = useSearch({ strict: false }) as PortfolioSearch;
    const navigate = useNavigate();
    const portfolio = usePortfolio(id);
    const me = useMe();
    const update = useUpdatePortfolio();
    const remove = useDeletePortfolio();
    const admin = isInstanceAdmin(me.data);
    const [editing, setEditing] = useState(false);
    const tab: PortfolioTab = search.tab ?? 'overview';

    if (portfolio.isLoading) {
        return (
            <div className='mx-auto w-full max-w-4xl px-4 py-6 md:px-6 md:py-8'>
                <Skeleton className='mb-3 h-8 w-64' />
                <Skeleton className='h-40' />
            </div>
        );
    }
    if (portfolio.error || !portfolio.data) {
        return (
            <div className='mx-auto w-full max-w-3xl px-4 py-16 text-center'>
                <h1 className='text-xl font-semibold text-ink'>
                    {portfolio.error?.message ?? `No portfolio called “${id}”`}
                </h1>
                <Link to='/portfolios' className='mt-4 inline-block text-sm font-medium text-accent hover:underline'>
                    All portfolios
                </Link>
            </div>
        );
    }
    const detail = portfolio.data;
    const title = detail.portfolio.name;
    return (
        <div>
            <div className='mx-auto w-full max-w-4xl px-4 pt-6 md:px-6 md:pt-8'>
                <Link
                    to='/portfolios'
                    className='inline-flex items-center gap-1.5 text-[13px] text-ink-3 hover:text-ink'
                >
                    <ArrowLeft className='size-3.5' /> Portfolios
                </Link>
                <header className='mt-2 flex flex-wrap items-start gap-3'>
                    <div className='min-w-0 flex-1'>
                        <h1 className='truncate text-[26px] font-semibold tracking-[-0.02em] text-ink'>{title}</h1>
                        {detail.portfolio.description && (
                            <p className='mt-0.5 text-sm text-ink-2 [overflow-wrap:anywhere]'>
                                {detail.portfolio.description}
                            </p>
                        )}
                    </div>
                    {admin && (
                        <div className='flex flex-wrap items-center gap-1.5'>
                            <Button
                                size='sm'
                                variant='secondary'
                                icon={<Pencil className='size-3.5' />}
                                onClick={() => setEditing(true)}
                            >
                                Edit
                            </Button>
                            {detail.portfolio.id !== 'default' && (
                                <Button
                                    size='sm'
                                    variant='danger'
                                    icon={<Trash2 className='size-3.5' />}
                                    busy={remove.isPending}
                                    onClick={() =>
                                        remove.mutate(detail.portfolio.id, {
                                            onSuccess: () => void navigate({ to: '/portfolios' }),
                                        })
                                    }
                                >
                                    Delete
                                </Button>
                            )}
                        </div>
                    )}
                </header>
                <nav
                    className='mt-5 flex gap-1 overflow-x-auto border-b border-line [scrollbar-width:none]'
                    aria-label='Portfolio sections'
                >
                    {PORTFOLIO_TABS.map((item) => (
                        <button
                            key={item}
                            type='button'
                            aria-current={item === tab ? 'page' : undefined}
                            onClick={() =>
                                void navigate({
                                    to: '/portfolios/$id',
                                    params: { id },
                                    search: item === 'overview' ? {} : { tab: item },
                                })
                            }
                            className={cx(
                                '-mb-px shrink-0 border-b-2 px-3 py-2 text-sm whitespace-nowrap',
                                item === tab
                                    ? 'border-accent font-medium text-ink'
                                    : 'border-transparent text-ink-3 hover:text-ink'
                            )}
                        >
                            {item === 'overview' ? 'Overview' : 'Board'}
                        </button>
                    ))}
                </nav>
            </div>
            {tab === 'board' ? (
                <PortfolioBoardView id={id} detail={detail} />
            ) : (
                <div className='mx-auto w-full max-w-4xl px-4 py-6 md:px-6 md:py-8'>
                    <PortfolioOverview detail={detail} />
                </div>
            )}
            {admin && editing && (
                <PortfolioFormDialog
                    key={`edit-${detail.portfolio.id}`}
                    open
                    onOpenChange={(open) => !open && setEditing(false)}
                    initial={{
                        name: detail.portfolio.name,
                        description: detail.portfolio.description,
                        missionTitle: detail.missionGoal?.title ?? '',
                        missionBody: detail.missionGoal?.body ?? '',
                    }}
                    saving={update.isPending}
                    onSave={(input) =>
                        update.mutate(
                            {
                                id: detail.portfolio.id,
                                patch: {
                                    name: input.name,
                                    description: input.description ?? '',
                                    ...(input.missionTitle !== undefined ? { missionTitle: input.missionTitle } : {}),
                                    ...(input.missionBody !== undefined ? { missionBody: input.missionBody } : {}),
                                },
                            },
                            { onSuccess: () => setEditing(false) }
                        )
                    }
                />
            )}
        </div>
    );
}
