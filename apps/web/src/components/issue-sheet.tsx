import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Bot, GitMerge, Link2, Lock, Play, RotateCcw, Send, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/lib/api';
import { formatTokens, formatUsd } from '@/lib/costs';
import {
    clockTime,
    PRIORITIES,
    RUN_ACTIVE,
    RUN_STATE_LABEL,
    relativeTime,
    runStateTone,
    STATUS_LABEL,
} from '@/lib/format';
import { flattenGoalTree, linkableGoals } from '@/lib/goals';
import {
    keys,
    useAgents,
    useGoals,
    useIssue,
    useIssueCost,
    useLatestRun,
    useProjectPermissions,
    useRunAction,
    useRunEvents,
    useRunFile,
    useUpdateIssue,
} from '@/lib/hooks';
import { toast } from '@/lib/toast';
import { type IssueStatus, type PipelineRun, STATUSES } from '@/lib/types';
import { Markdown } from './markdown';
import { PluginPanels } from './plugins';
import {
    Badge,
    Button,
    cx,
    IconButton,
    Input,
    PipelineBar,
    Select,
    SheetClose,
    SideSheet,
    Skeleton,
    Textarea,
} from './ui';

/** One issue: details, status, blockers and its thread with agents. */
export function IssueSheet({
    project,
    issueKey,
    onClose,
    onOpen,
}: {
    project?: string;
    issueKey?: string;
    onClose: () => void;
    onOpen: (key: string) => void;
}) {
    const open = Boolean(project && issueKey);
    return (
        <SideSheet open={open} onOpenChange={(o) => !o && onClose()} label={issueKey ? `Issue ${issueKey}` : 'Issue'}>
            {open && (
                <IssueDetail
                    key={`${project}/${issueKey}`}
                    project={project as string}
                    issueKey={issueKey as string}
                    onOpen={onOpen}
                />
            )}
        </SideSheet>
    );
}

function IssueDetail({
    project,
    issueKey,
    onOpen,
}: {
    project: string;
    issueKey: string;
    onOpen: (key: string) => void;
}) {
    const query = useIssue(project, issueKey);
    const costQuery = useIssueCost(project, issueKey);
    const agentsQuery = useAgents(project);
    const goalsQuery = useGoals();
    const update = useUpdateIssue();
    const access = useProjectPermissions(project);
    const canEdit = access.can('edit_issue');
    const canMove = access.can('move');
    const canComment = access.can('comment');
    const client = useQueryClient();
    const [editing, setEditing] = useState(false);
    const [title, setTitle] = useState('');
    const [body, setBody] = useState('');
    const [reply, setReply] = useState('');
    const [blocker, setBlocker] = useState('');
    const issue = query.data;

    const refresh = () => {
        void client.invalidateQueries({ queryKey: keys.issue(project, issueKey) });
        void client.invalidateQueries({ queryKey: keys.issues });
    };
    const comment = useMutation({
        mutationFn: (text: string) => api.comment(project, issueKey, text),
        onSuccess: () => {
            setReply('');
            refresh();
        },
        onError: (e) => toast(e.message, true),
    });
    const blockers = useMutation({
        mutationFn: ({ add, key }: { add: boolean; key: string }) =>
            add ? api.addBlocker(project, issueKey, key) : api.removeBlocker(project, issueKey, key),
        onSuccess: () => {
            setBlocker('');
            refresh();
        },
        onError: (e) => toast(e.message, true),
    });
    const patch = (p: Parameters<typeof api.update>[2]) => update.mutate({ project, key: issueKey, patch: p });

    if (query.isLoading) {
        return (
            <div className='space-y-3 p-5'>
                <Skeleton className='h-6 w-40' />
                <Skeleton className='h-8 w-3/4' />
                <Skeleton className='h-40' />
            </div>
        );
    }
    if (!issue) {
        return (
            <div className='p-6'>
                <p className='text-sm text-bad'>{query.error?.message ?? 'Issue not found'}</p>
                <SheetClose asChild>
                    <Button className='mt-4'>Close</Button>
                </SheetClose>
            </div>
        );
    }

    return (
        <>
            <div className='flex items-center gap-2 border-b border-line px-5 py-3 pt-[max(12px,env(safe-area-inset-top))]'>
                <span className='font-mono text-sm text-ink-2'>{issue.key}</span>
                <span className='text-sm text-ink-3'>· {issue.project}</span>
                {issue.source !== 'native' && <Badge>from {issue.source}</Badge>}
                <SheetClose asChild>
                    <IconButton label='Close' className='ml-auto'>
                        <X className='size-[18px]' />
                    </IconButton>
                </SheetClose>
            </div>

            <div className='min-h-0 flex-1 overflow-y-auto'>
                <div className='px-5 pt-4'>
                    {editing && canEdit ? (
                        <div className='space-y-3'>
                            <Input value={title} onChange={(e) => setTitle(e.target.value)} aria-label='Title' />
                            <Textarea
                                rows={10}
                                value={body}
                                onChange={(e) => setBody(e.target.value)}
                                aria-label='Details'
                            />
                            <div className='flex gap-2'>
                                <Button
                                    variant='primary'
                                    size='sm'
                                    disabled={!title.trim()}
                                    onClick={() => {
                                        patch({ title: title.trim(), body });
                                        setEditing(false);
                                    }}
                                >
                                    Save
                                </Button>
                                <Button size='sm' variant='ghost' onClick={() => setEditing(false)}>
                                    Cancel
                                </Button>
                            </div>
                        </div>
                    ) : (
                        <>
                            <h2 className='text-[20px] leading-snug font-semibold tracking-[-0.015em] text-ink'>
                                {issue.title}
                            </h2>
                            {issue.lockedBy && issue.status === 'in_progress' && (
                                <p className='mt-2 inline-flex items-center gap-1.5 text-[13px] text-live'>
                                    <Bot className='size-4' /> An agent is working on this
                                </p>
                            )}
                            {issue.body ? (
                                <Markdown text={issue.body} className='mt-3 text-ink-2' />
                            ) : (
                                <p className='mt-3 text-sm text-ink-3'>No details yet.</p>
                            )}
                            {canEdit && (
                                <Button
                                    size='sm'
                                    variant='quiet'
                                    className='mt-2'
                                    onClick={() => {
                                        setTitle(issue.title);
                                        setBody(issue.body);
                                        setEditing(true);
                                    }}
                                >
                                    Edit
                                </Button>
                            )}
                        </>
                    )}
                    {issue.acceptance.length > 0 && (
                        <div className='mt-4'>
                            <h3 className='mb-1.5 text-[13px] font-medium text-ink-2'>Acceptance</h3>
                            <ul className='list-disc space-y-1 pl-5 text-sm text-ink'>
                                {issue.acceptance.map((a) => (
                                    <li key={a}>{a}</li>
                                ))}
                            </ul>
                        </div>
                    )}
                </div>

                <dl className='mx-5 mt-5 grid grid-cols-[110px_1fr] items-center gap-x-3 gap-y-2.5 rounded-2xl border border-line p-4 text-sm'>
                    <dt className='text-ink-3'>Status</dt>
                    <dd>
                        {canMove ? (
                            <Select
                                value={issue.status}
                                onChange={(v) => patch({ status: v as IssueStatus })}
                                aria-label='Status'
                                className='h-9'
                            >
                                {STATUSES.map((s) => (
                                    <option key={s} value={s}>
                                        {STATUS_LABEL[s]}
                                    </option>
                                ))}
                            </Select>
                        ) : (
                            <span className='text-ink'>{STATUS_LABEL[issue.status]}</span>
                        )}
                    </dd>
                    <dt className='text-ink-3'>Priority</dt>
                    <dd>
                        {canEdit ? (
                            <Select
                                value={String(issue.priority)}
                                onChange={(v) => patch({ priority: Number(v) })}
                                aria-label='Priority'
                                className='h-9'
                            >
                                {PRIORITIES.map((p, i) => (
                                    <option key={p} value={i}>
                                        {p}
                                    </option>
                                ))}
                            </Select>
                        ) : (
                            <span className='text-ink'>{PRIORITIES[issue.priority] ?? issue.priority}</span>
                        )}
                    </dd>
                    <dt className='text-ink-3'>Assignee</dt>
                    <dd>
                        {canEdit ? (
                            <Select
                                value={issue.assignee ?? ''}
                                onChange={(v) => patch({ assignee: v || null })}
                                aria-label='Assignee'
                                className='h-9'
                            >
                                <option value=''>Any agent</option>
                                {(agentsQuery.data ?? []).map((agent) => (
                                    <option key={agent.name} value={agent.name}>
                                        {agent.name} · {agent.role}
                                        {agent.paused ? ' (paused)' : ''}
                                    </option>
                                ))}
                                {issue.assignee &&
                                    !(agentsQuery.data ?? []).some((agent) => agent.name === issue.assignee) && (
                                        <option value={issue.assignee}>{issue.assignee} (not in team)</option>
                                    )}
                            </Select>
                        ) : (
                            <span className='text-ink'>{issue.assignee || 'Any agent'}</span>
                        )}
                    </dd>
                    <dt className='text-ink-3'>Goal</dt>
                    <dd>
                        {(() => {
                            const allGoals = goalsQuery.data ?? [];
                            const options = linkableGoals(allGoals, project);
                            const linked = flattenGoalTree(allGoals).find((goal) => goal.id === issue.goalId);
                            if (canEdit) {
                                const missing =
                                    issue.goalId !== null && !options.some((goal) => goal.id === issue.goalId);
                                return (
                                    <Select
                                        value={issue.goalId !== null ? String(issue.goalId) : ''}
                                        onChange={(v) => patch({ goalId: v ? Number(v) : null })}
                                        aria-label='Goal'
                                        className='h-9'
                                    >
                                        <option value=''>No goal</option>
                                        {options.map((goal) => (
                                            <option key={goal.id} value={String(goal.id)}>
                                                #{goal.id} {goal.title}
                                                {goal.project === null ? ' (mission)' : ''}
                                            </option>
                                        ))}
                                        {missing && (
                                            <option value={String(issue.goalId)}>
                                                #{issue.goalId} {linked?.title ?? 'goal'}
                                            </option>
                                        )}
                                    </Select>
                                );
                            }
                            return (
                                <span className='text-ink'>
                                    {issue.goalId === null ? 'No goal' : `#${issue.goalId} ${linked?.title ?? 'goal'}`}
                                </span>
                            );
                        })()}
                    </dd>
                    <dt className='text-ink-3'>Cost</dt>
                    <dd className='tnum min-w-0 text-ink-2 [overflow-wrap:anywhere]'>
                        {costQuery.data
                            ? costQuery.data.costUsd || costQuery.data.tokensTotal
                                ? `${formatUsd(costQuery.data.costUsd)} · ${formatTokens(costQuery.data.tokensTotal)} tokens · ${costQuery.data.runs} run${costQuery.data.runs === 1 ? '' : 's'}`
                                : 'No cost yet'
                            : '—'}
                    </dd>
                    {issue.labels.length > 0 && (
                        <>
                            <dt className='text-ink-3'>Labels</dt>
                            <dd className='flex flex-wrap gap-1.5'>
                                {issue.labels.map((l) => (
                                    <Badge key={l}>{l}</Badge>
                                ))}
                            </dd>
                        </>
                    )}
                    <dt className='self-start pt-1 text-ink-3'>Waits on</dt>
                    <dd className='space-y-2'>
                        {issue.blockedBy.length > 0 ? (
                            <div className='flex flex-wrap gap-1.5'>
                                {issue.blockedBy.map((b) => (
                                    <span key={b} className='inline-flex items-center rounded-md border border-line'>
                                        <button
                                            type='button'
                                            onClick={() => onOpen(b)}
                                            className={cx(
                                                'px-2 py-0.5 font-mono text-xs hover:underline',
                                                issue.openBlockers.includes(b)
                                                    ? 'text-warn-ink'
                                                    : 'text-ink-3 line-through'
                                            )}
                                        >
                                            {b}
                                        </button>
                                        {canEdit && (
                                            <button
                                                type='button'
                                                aria-label={`Stop waiting on ${b}`}
                                                onClick={() => blockers.mutate({ add: false, key: b })}
                                                className='border-l border-line px-1 text-ink-3 hover:text-bad'
                                            >
                                                <X className='size-3' />
                                            </button>
                                        )}
                                    </span>
                                ))}
                            </div>
                        ) : (
                            !canEdit && <span className='text-ink-3'>None</span>
                        )}
                        {canEdit && (
                            <form
                                className='flex gap-2'
                                onSubmit={(e) => {
                                    e.preventDefault();
                                    if (blocker.trim()) blockers.mutate({ add: true, key: blocker.trim() });
                                }}
                            >
                                <Input
                                    value={blocker}
                                    onChange={(e) => setBlocker(e.target.value)}
                                    placeholder='Issue key, e.g. T-3'
                                    className='h-9'
                                    aria-label='Add a blocker'
                                />
                                <Button
                                    size='sm'
                                    type='submit'
                                    icon={<Link2 className='size-3.5' />}
                                    disabled={!blocker.trim()}
                                    className='h-9'
                                >
                                    Add
                                </Button>
                            </form>
                        )}
                    </dd>
                    {issue.sourceRef && (
                        <>
                            <dt className='text-ink-3'>Source</dt>
                            <dd className='truncate font-mono text-xs text-ink-2'>{issue.sourceRef}</dd>
                        </>
                    )}
                </dl>

                <RunSection
                    project={project}
                    issueKey={issueKey}
                    issueStatus={issue.status}
                    canRun={access.can('run')}
                />

                <PluginPanels placement='card' project={project} issue={issueKey} className='mt-8 px-5' />

                <section className='px-5 pt-6 pb-4'>
                    <h3 className='mb-3 text-[15px] font-semibold text-ink'>Thread</h3>
                    {issue.comments.length === 0 && (
                        <p className='text-sm text-ink-3'>
                            Nothing yet. Agents post their notes here, and you can reply.
                        </p>
                    )}
                    <ol className='space-y-4'>
                        {issue.comments.map((c) => (
                            <li key={c.id} className='flex gap-3'>
                                <span
                                    aria-hidden
                                    className={cx(
                                        'mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold',
                                        c.authorKind === 'agent'
                                            ? 'bg-live-soft text-live'
                                            : c.authorKind === 'system'
                                              ? 'bg-sunken text-ink-3'
                                              : 'bg-accent-soft text-accent'
                                    )}
                                >
                                    {c.authorKind === 'agent' ? (
                                        <Bot className='size-4' />
                                    ) : c.authorKind === 'system' ? (
                                        <Lock className='size-3.5' />
                                    ) : (
                                        c.author.slice(0, 1).toUpperCase()
                                    )}
                                </span>
                                <div className='min-w-0 flex-1'>
                                    <div className='flex items-baseline gap-2 text-[13px]'>
                                        <span className='font-medium text-ink'>{c.author}</span>
                                        <time
                                            className='text-ink-3'
                                            dateTime={c.createdAt}
                                            title={new Date(c.createdAt).toLocaleString()}
                                        >
                                            {relativeTime(c.createdAt)}
                                        </time>
                                    </div>
                                    <Markdown text={c.body} className='mt-0.5' />
                                </div>
                            </li>
                        ))}
                    </ol>
                </section>
            </div>

            {canComment && (
                <form
                    className='flex items-end gap-2 border-t border-line px-4 py-3 pb-[max(12px,env(safe-area-inset-bottom))]'
                    onSubmit={(e) => {
                        e.preventDefault();
                        if (reply.trim()) comment.mutate(reply.trim());
                    }}
                >
                    <Textarea
                        rows={1}
                        value={reply}
                        onChange={(e) => setReply(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && reply.trim())
                                comment.mutate(reply.trim());
                        }}
                        placeholder='Reply or give an agent direction'
                        className='max-h-40 min-h-10'
                        aria-label='Reply'
                    />
                    <IconButton
                        type='submit'
                        label='Send'
                        disabled={!reply.trim() || comment.isPending}
                        className='size-10 shrink-0 bg-accent text-accent-ink hover:bg-accent hover:text-accent-ink'
                    >
                        <Send className='size-4' />
                    </IconButton>
                </form>
            )}
        </>
    );
}

function RunSection({
    project,
    issueKey,
    issueStatus,
    canRun,
}: {
    project: string;
    issueKey: string;
    issueStatus: IssueStatus;
    canRun: boolean;
}) {
    const latest = useLatestRun(project, issueKey);
    const run = latest.data ?? null;
    const events = useRunEvents(run?.id);
    const verify = useRunFile(run?.id, 'verify.md');
    const action = useRunAction();
    const [resumeOpen, setResumeOpen] = useState(false);
    const [note, setNote] = useState('');

    const state = run?.state ?? '';
    const active = RUN_ACTIVE.has(state);
    const closed = issueStatus === 'done' || issueStatus === 'cancelled';
    const verdict = run?.data.verdict === 'PASS' || run?.data.verdict === 'FAIL' ? run.data.verdict : null;
    const mergeRetry = state === 'needs-human' && verdict === 'PASS' && String(run?.step ?? '').startsWith('merge');
    const canRunNow = !closed && !active && (!run || ['merged', 'stopped'].includes(state));
    const canResume = !closed && !active && Boolean(run) && !['passed', 'merged'].includes(state);
    const canMerge = state === 'passed' || mergeRetry;
    const canClean = Boolean(run) && !active && state !== 'merged';
    const pipelineRun: PipelineRun = {
        state,
        step: run?.step,
        verdict,
        checks: (run?.data.checks as PipelineRun['checks']) ?? null,
    };
    const go = (kind: 'run' | 'verify' | 'merge' | 'clean') => action.mutate({ project, key: issueKey, action: kind });

    return (
        <section className='px-5 pt-6'>
            <div className='flex flex-wrap items-center gap-2'>
                <h3 className='text-[15px] font-semibold text-ink'>Latest run</h3>
                {run && <Badge tone={runStateTone(state)}>{RUN_STATE_LABEL[state] ?? state}</Badge>}
            </div>
            {run ? (
                <>
                    {run.step && <p className='mt-1 text-[13px] text-ink-2'>{run.step}</p>}
                    {state === 'waiting' && typeof run.data.question === 'string' && run.data.question.trim() && (
                        <div className='mt-2 rounded-lg border border-line bg-wait-soft px-3 py-2 text-[13px] text-warn-ink [overflow-wrap:anywhere]'>
                            <span className='font-medium'>Question:</span> {run.data.question}
                        </div>
                    )}
                    <div className='mt-3 max-w-xl'>
                        <PipelineBar run={pipelineRun} labels />
                    </div>
                </>
            ) : (
                <p className='mt-1 text-sm text-ink-3'>No run yet.</p>
            )}

            {canRun && (
                <div className='mt-3 flex flex-wrap gap-2'>
                    <Button
                        size='sm'
                        icon={<Play className='size-3.5' />}
                        disabled={!canRunNow}
                        busy={action.isPending && action.variables?.action === 'run'}
                        onClick={() => go('run')}
                    >
                        Run
                    </Button>
                    <Button
                        size='sm'
                        icon={<RotateCcw className='size-3.5' />}
                        disabled={!canResume}
                        onClick={() => setResumeOpen((v) => !v)}
                    >
                        Resume
                    </Button>
                    <Button
                        size='sm'
                        variant='primary'
                        icon={<GitMerge className='size-3.5' />}
                        disabled={!canMerge}
                        busy={action.isPending && action.variables?.action === 'merge'}
                        onClick={() => go('merge')}
                    >
                        Merge
                    </Button>
                    <Button
                        size='sm'
                        variant='danger'
                        icon={<Trash2 className='size-3.5' />}
                        disabled={!canClean}
                        busy={action.isPending && action.variables?.action === 'clean'}
                        onClick={() => go('clean')}
                    >
                        Clean
                    </Button>
                </div>
            )}

            {canRun && resumeOpen && canResume && (
                <form
                    className='mt-3 flex items-end gap-2'
                    onSubmit={(e) => {
                        e.preventDefault();
                        action.mutate({
                            project,
                            key: issueKey,
                            action: 'resume',
                            note: note.trim() || undefined,
                        });
                        setResumeOpen(false);
                        setNote('');
                    }}
                >
                    <Textarea
                        rows={2}
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder='Note for the agent (optional)'
                        aria-label='Resume note'
                        className='min-h-16'
                    />
                    <Button size='sm' type='submit' busy={action.isPending && action.variables?.action === 'resume'}>
                        Resume
                    </Button>
                </form>
            )}

            {run && (
                <div className='mt-5'>
                    <h4 className='mb-2 text-[13px] font-medium text-ink-2'>Live events</h4>
                    {(events.data ?? []).length === 0 ? (
                        <p className='text-sm text-ink-3'>No events yet.</p>
                    ) : (
                        <ol className='max-h-56 space-y-0.5 overflow-y-auto rounded-xl border border-line bg-bg p-2 text-[12.5px]'>
                            {(events.data ?? []).map((event) => (
                                <li
                                    key={`${event.ts}-${event.actor}-${event.kind}-${event.text}`}
                                    className='grid grid-cols-[44px_72px_1fr] gap-2 rounded px-1 py-0.5'
                                >
                                    <span className='tnum text-ink-3'>{clockTime(event.ts)}</span>
                                    <span className='truncate text-ink-3'>{event.actor}</span>
                                    <span
                                        className={cx(
                                            'min-w-0 [overflow-wrap:anywhere]',
                                            event.kind === 'warn'
                                                ? 'text-warn-ink'
                                                : event.kind === 'done'
                                                  ? 'text-done'
                                                  : 'text-ink-2'
                                        )}
                                    >
                                        {event.text}
                                    </span>
                                </li>
                            ))}
                        </ol>
                    )}
                    {Boolean(run.data.error) && (
                        <p className='mt-3 rounded-lg border border-line bg-bad-soft px-3 py-2 text-[13px] text-bad [overflow-wrap:anywhere]'>
                            {String(run.data.error).slice(0, 1000)}
                        </p>
                    )}
                    {verify.data?.trim() ? (
                        <div className='mt-5'>
                            <h4 className='mb-2 text-[13px] font-medium text-ink-2'>Verifier</h4>
                            <Markdown text={verify.data} className='max-w-[78ch] text-ink-2' />
                        </div>
                    ) : null}
                </div>
            )}
        </section>
    );
}
