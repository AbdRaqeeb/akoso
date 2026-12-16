/**
 * The Kanban board: one column per status, cards move as agents work.
 * Drag cards between columns to change status, or within a column to change
 * order (that is the order agents pick work in). Works with mouse and touch
 * (press and hold). Keyboard users move a card from its sheet (Status), so
 * the card stays one plain button and Enter opens it.
 */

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
import { useNavigate, useSearch } from '@tanstack/react-router';
import { Bot, KanbanSquare, Link2, Plus, Search } from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import { IssueSheet } from '@/components/issue-sheet';
import { NewIssueDialog } from '@/components/new-issue';
import { Badge, Button, Chip, cx, Empty, IconButton, Input, Skeleton } from '@/components/ui';
import { COLUMNS, PRIORITIES, RUN_ACTIVE, RUN_STATE_LABEL } from '@/lib/format';
import { keys, useIssues, useMoveIssue, useProjectPermissionsMap, useProjects, useRuns } from '@/lib/hooks';
import type { Issue, IssueStatus, Run } from '@/lib/types';

export interface BoardSearch {
    /** Filter the board to one project. */
    project?: string;
    /** Open this issue's sheet. */
    issue?: string;
    /** The open issue's project, when the board shows all projects. */
    ip?: string;
}

const SEP = '\t';
const idOf = (i: Pick<Issue, 'project' | 'key'>) => `${i.project}${SEP}${i.key}`;
const parseId = (id: string) => {
    const [project = '', key = ''] = id.split(SEP);
    return { project, key };
};
/** Done is ordered by when it closed (newest first) and shows the latest few. */
const DONE_LIMIT = 25;

type Columns = Record<IssueStatus, string[]>;

const COLUMN_IDS = new Set<string>(COLUMNS.map((c) => c.status));

/**
 * Drop where the pointer is. Over a card: that card. Over a column's empty
 * space: the column. Between columns: the nearest thing.
 */
const dropTarget: CollisionDetection = (args) => {
    const hits = pointerWithin(args);
    if (hits.length) {
        const card = hits.find((h) => !COLUMN_IDS.has(String(h.id)));
        return [card ?? (hits[0] as (typeof hits)[number])];
    }
    return closestCorners(args);
};

function buildColumns(issues: Issue[]): Columns {
    const cols = Object.fromEntries(COLUMNS.map((c) => [c.status, [] as string[]])) as unknown as Columns;
    cols.cancelled = [];
    const sorted = [...issues].sort((a, b) => a.position - b.position || a.id - b.id);
    for (const issue of sorted) cols[issue.status].push(idOf(issue));
    const byId = new Map(issues.map((i) => [idOf(i), i]));
    cols.done.sort((a, b) => (byId.get(b)?.closedAt ?? '').localeCompare(byId.get(a)?.closedAt ?? ''));
    return cols;
}

function columnOf(cols: Columns, id: string): IssueStatus | undefined {
    if ((COLUMNS as { status: string }[]).some((c) => c.status === id)) return id as IssueStatus;
    return (Object.keys(cols) as IssueStatus[]).find((s) => cols[s].includes(id));
}

export function BoardPage() {
    const search = useSearch({ strict: false }) as BoardSearch;
    const navigate = useNavigate();
    const client = useQueryClient();
    const issuesQuery = useIssues();
    const projects = useProjects();
    const runsQuery = useRuns();
    const move = useMoveIssue();
    const projectNames = useMemo(() => (projects.data ?? []).map((p) => p.name), [projects.data]);
    const access = useProjectPermissionsMap(projectNames);
    const editableNames = projectNames.filter((name) => access.can(name, 'edit_issue'));
    const canCreate = search.project ? access.can(search.project, 'edit_issue') : editableNames.length > 0;
    const [query, setQuery] = useState('');
    const [creating, setCreating] = useState<IssueStatus | null>(null);
    const [showAllDone, setShowAllDone] = useState(false);
    const [dragging, setDragging] = useState<string | null>(null);
    const [draft, setDraft] = useState<Columns | null>(null);

    const setSearch = (next: Partial<BoardSearch>) =>
        void navigate({ to: '/', search: (prev: BoardSearch) => ({ ...prev, ...next }) });

    const visible = useMemo(() => {
        const text = query.trim().toLowerCase();
        return (issuesQuery.data ?? []).filter(
            (i) =>
                (!search.project || i.project === search.project) &&
                (!text ||
                    i.key.toLowerCase().includes(text) ||
                    i.title.toLowerCase().includes(text) ||
                    i.labels.some((l) => l.toLowerCase().includes(text)))
        );
    }, [issuesQuery.data, search.project, query]);
    const byId = useMemo(() => new Map(visible.map((i) => [idOf(i), i])), [visible]);
    const latestRuns = useMemo(() => {
        const map = new Map<string, Run>();
        for (const run of runsQuery.data ?? []) {
            const key = `${run.project}${SEP}${run.task}`;
            if (!map.has(key)) map.set(key, run);
        }
        return map;
    }, [runsQuery.data]);
    const columns = draft ?? buildColumns(visible);

    const sensors = useSensors(
        useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
        useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 6 } })
    );

    const onDragStart = (e: DragStartEvent) => {
        const issue = byId.get(String(e.active.id));
        if (!issue || !access.can(issue.project, 'move')) return;
        setDragging(String(e.active.id));
        setDraft(buildColumns(visible));
    };

    const onDragOver = (e: DragOverEvent) => {
        const over = e.over?.id;
        if (!draft || over === undefined) return;
        const id = String(e.active.id);
        const from = columnOf(draft, id);
        const to = columnOf(draft, String(over));
        if (!from || !to || from === to) return;
        // Moving into another column: insert where the pointer is.
        const target = draft[to];
        const index = target.indexOf(String(over));
        setDraft({
            ...draft,
            [from]: draft[from].filter((x) => x !== id),
            [to]: [
                ...target.slice(0, index < 0 ? target.length : index),
                id,
                ...target.slice(index < 0 ? target.length : index),
            ],
        });
    };

    const onDragEnd = (e: DragEndEvent) => {
        const id = String(e.active.id);
        const current = draft;
        setDragging(null);
        setDraft(null);
        const issue = byId.get(id);
        if (!current || !issue || !e.over || !access.can(issue.project, 'move')) return;
        const to = columnOf(current, id);
        if (!to) return;
        let order = current[to];
        const overId = String(e.over.id);
        if (columnOf(current, overId) === to && overId !== to) {
            order = arrayMove(order, order.indexOf(id), order.indexOf(overId));
        }
        const changedStatus = to !== issue.status;
        // Only the dragged card's project, and never Done (sorted by close time).
        const sameProject = order
            .map(parseId)
            .filter((x) => x.project === issue.project)
            .map((x) => x.key);
        const finalOrder = to === 'done' ? [] : sameProject;
        // Show the result at once; the server confirms (or the board rolls back on refetch).
        client.setQueryData<Issue[]>(keys.issues, (list) => {
            if (!list) return list;
            const slots = finalOrder
                .map((k) => list.find((i) => i.project === issue.project && i.key === k)?.position ?? 0)
                .sort((a, b) => a - b);
            return list.map((i) => {
                if (i.project !== issue.project) return i;
                const at = finalOrder.indexOf(i.key);
                const next =
                    at >= 0 && new Set(slots).size === slots.length ? { ...i, position: slots[at] as number } : i;
                return i.key === issue.key ? { ...next, status: to } : next;
            });
        });
        if (!changedStatus && finalOrder.join() === columnOrder(visible, issue.project, to).join()) return;
        move.mutate({ project: issue.project, key: issue.key, status: to, changedStatus, order: finalOrder });
    };

    if (issuesQuery.isLoading) {
        return (
            <div className='flex gap-3 p-4 md:p-6'>
                {COLUMNS.map((c) => (
                    <Skeleton key={c.status} className='h-80 w-72 shrink-0' />
                ))}
            </div>
        );
    }
    if (issuesQuery.error) {
        return <div className='p-6 text-sm text-bad'>Could not load issues: {issuesQuery.error.message}</div>;
    }

    const noProjects = projects.data && projectNames.length === 0;

    return (
        <div className='flex h-full min-h-0 flex-col'>
            <header className='flex flex-wrap items-center gap-2 px-4 pt-4 pb-3 md:px-6 md:pt-6'>
                <h1 className='mr-2 text-[22px] font-semibold tracking-[-0.02em] md:text-[26px]'>
                    {search.project ?? 'Board'}
                </h1>
                <div className='relative order-last w-full md:order-none md:ml-auto md:w-64'>
                    <Search className='pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3' />
                    <Input
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder='Filter by key, title or label'
                        className='pl-9'
                        aria-label='Filter issues'
                    />
                </div>
                {canCreate && (
                    <Button
                        variant='primary'
                        icon={<Plus className='size-4' />}
                        onClick={() => setCreating('todo')}
                        className='ml-auto md:ml-0'
                    >
                        New issue
                    </Button>
                )}
            </header>
            {projectNames.length > 1 && (
                <div className='flex gap-2 overflow-x-auto px-4 pb-3 [scrollbar-width:none] md:px-6'>
                    <Chip active={!search.project} onClick={() => setSearch({ project: undefined })}>
                        All projects
                    </Chip>
                    {projectNames.map((name) => (
                        <Chip key={name} active={search.project === name} onClick={() => setSearch({ project: name })}>
                            {name}
                        </Chip>
                    ))}
                </div>
            )}

            {noProjects ? (
                <div className='p-4 md:p-6'>
                    <Empty icon={<KanbanSquare className='size-8' />} title='No projects yet'>
                        Run <code className='font-mono'>akoso init</code> inside a git repo, then{' '}
                        <code className='font-mono'>akoso sync</code> to bring in its plan.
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
                    <div className='board-scroll flex min-h-0 flex-1 gap-3 overflow-x-auto px-4 pb-[calc(84px+env(safe-area-inset-bottom))] md:px-6 md:pb-6'>
                        {COLUMNS.map((column) => {
                            const ids = columns[column.status];
                            const limited = column.status === 'done' && !showAllDone ? ids.slice(0, DONE_LIMIT) : ids;
                            return (
                                <BoardColumn
                                    key={column.status}
                                    status={column.status}
                                    label={column.label}
                                    hint={column.hint}
                                    tone={column.tone}
                                    ids={limited}
                                    total={ids.length}
                                    byId={byId}
                                    latestRuns={latestRuns}
                                    showProject={!search.project}
                                    canMove={(issue) => access.can(issue.project, 'move')}
                                    onOpen={(i) =>
                                        setSearch({ issue: i.key, ip: search.project ? undefined : i.project })
                                    }
                                    onAdd={
                                        column.status === 'done' || !canCreate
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
                                showProject={!search.project}
                                lifted
                            />
                        ) : null}
                    </DragOverlay>
                </DndContext>
            )}

            <NewIssueDialog
                open={creating !== null}
                status={creating ?? 'todo'}
                project={search.project}
                projects={editableNames}
                onOpenChange={(o) => !o && setCreating(null)}
            />
            <IssueSheet
                project={search.issue ? (search.ip ?? search.project) : undefined}
                issueKey={search.issue}
                onClose={() => setSearch({ issue: undefined, ip: undefined })}
                onOpen={(key) => setSearch({ issue: key })}
            />
        </div>
    );
}

function columnOrder(issues: Issue[], project: string, status: IssueStatus): string[] {
    return issues
        .filter((i) => i.project === project && i.status === status)
        .sort((a, b) => a.position - b.position || a.id - b.id)
        .map((i) => i.key);
}

const columnTone: Record<string, string> = {
    idle: 'bg-ink-3',
    live: 'bg-live',
    merge: 'bg-merge',
    done: 'bg-done',
    wait: 'bg-wait',
    bad: 'bg-bad',
};

function BoardColumn({
    status,
    label,
    hint,
    tone,
    ids,
    total,
    byId,
    latestRuns,
    showProject,
    canMove,
    onOpen,
    onAdd,
    more,
}: {
    status: IssueStatus;
    label: string;
    hint: string;
    tone: string;
    ids: string[];
    total: number;
    byId: Map<string, Issue>;
    latestRuns: Map<string, Run>;
    showProject: boolean;
    canMove: (issue: Issue) => boolean;
    onOpen: (i: Issue) => void;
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
                <span aria-hidden className={cx('size-2 rounded-full', columnTone[tone])} />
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
                            <SortableCard
                                key={id}
                                id={id}
                                issue={issue}
                                run={latestRuns.get(id)}
                                showProject={showProject}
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

function SortableCard({
    id,
    issue,
    run,
    showProject,
    canMove,
    onOpen,
}: {
    id: string;
    issue: Issue;
    run?: Run;
    showProject: boolean;
    canMove: boolean;
    onOpen: (i: Issue) => void;
}) {
    // Pointer and touch listeners only: dnd-kit's attributes would make this
    // wrapper a second button around the card's own.
    const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id, disabled: !canMove });
    return (
        <div
            ref={setNodeRef}
            style={{ transform: CSS.Transform.toString(transform), transition }}
            className={cx(isDragging && 'opacity-40')}
            {...(canMove ? listeners : {})}
        >
            <Card issue={issue} run={run} showProject={showProject} onOpen={() => onOpen(issue)} />
        </div>
    );
}

const priorityTone = ['bad', 'wait'] as const;

export const Card = memo(function Card({
    issue,
    run,
    showProject,
    onOpen,
    lifted,
}: {
    issue: Issue;
    run?: Run;
    showProject: boolean;
    onOpen?: () => void;
    lifted?: boolean;
}) {
    const working = Boolean(issue.lockedBy) && issue.status === 'in_progress';
    const live = Boolean(run && RUN_ACTIVE.has(run.state));
    const question = run?.state === 'waiting';
    const showStep = Boolean(run?.step && (live || question || ['built', 'passed'].includes(run.state)));
    return (
        <button
            type='button'
            onClick={onOpen}
            className={cx(
                'w-full touch-manipulation rounded-xl border border-line bg-surface p-3 text-left transition-[border-color,box-shadow] hover:border-line-strong focus-visible:outline-2',
                lifted && 'rotate-1 shadow-pop'
            )}
        >
            <div className='flex items-center gap-2 text-xs text-ink-3'>
                <span className='font-mono'>{issue.key}</span>
                {showProject && <span className='truncate'>· {issue.project}</span>}
                {working && (
                    <span
                        className='ml-auto inline-flex items-center gap-1 text-live'
                        title={`Checked out by ${issue.lockedBy}`}
                    >
                        <Bot className='size-3.5' />
                        <span className='size-1.5 rounded-full bg-live [animation:sector-pulse_1.8s_ease-in-out_infinite]' />
                    </span>
                )}
            </div>
            <p className='mt-1 line-clamp-3 text-[14px] leading-snug text-ink'>{issue.title}</p>
            {question && (
                <div className='mt-2 flex min-w-0 items-center gap-1.5'>
                    <Badge tone='wait'>question</Badge>
                    {typeof run?.data.question === 'string' && run.data.question.trim() && (
                        <span className='min-w-0 truncate text-xs text-warn-ink'>{run.data.question}</span>
                    )}
                </div>
            )}
            {run && showStep && !question && (
                <p
                    className={cx('mt-1 flex items-center gap-1.5 truncate text-xs', live ? 'text-live' : 'text-ink-3')}
                    title={run.step ?? RUN_STATE_LABEL[run.state] ?? run.state}
                >
                    {live && (
                        <span className='size-1.5 shrink-0 rounded-full bg-live [animation:sector-pulse_1.8s_ease-in-out_infinite]' />
                    )}
                    <span className='truncate'>{run.step ?? RUN_STATE_LABEL[run.state] ?? run.state}</span>
                </p>
            )}
            {(issue.priority < 2 || issue.labels.length > 0 || issue.blockedBy.length > 0 || issue.assignee) && (
                <div className='mt-2 flex flex-wrap items-center gap-1.5'>
                    {issue.priority < 2 && (
                        <Badge tone={priorityTone[issue.priority]}>{PRIORITIES[issue.priority]}</Badge>
                    )}
                    {issue.blockedBy.length > 0 && (
                        <Badge tone='wait'>
                            <Link2 className='size-3' />
                            waits on {issue.blockedBy.length}
                        </Badge>
                    )}
                    {issue.labels.slice(0, 2).map((l) => (
                        <Badge key={l}>{l}</Badge>
                    ))}
                    {issue.assignee && <span className='ml-auto text-xs text-ink-3'>@{issue.assignee}</span>}
                </div>
            )}
        </button>
    );
});
