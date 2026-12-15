import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Bot, Link2, Lock, Send, X } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/lib/api';
import { PRIORITIES, relativeTime, STATUS_LABEL } from '@/lib/format';
import { keys, useIssue, useUpdateIssue } from '@/lib/hooks';
import { toast } from '@/lib/toast';
import { type IssueStatus, STATUSES } from '@/lib/types';
import { Markdown } from './markdown';
import { Badge, Button, cx, IconButton, Input, Select, SheetClose, SideSheet, Skeleton, Textarea } from './ui';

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
    const update = useUpdateIssue();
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
                    {editing ? (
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
                    </dd>
                    <dt className='text-ink-3'>Priority</dt>
                    <dd>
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
                    </dd>
                    <dt className='text-ink-3'>Assignee</dt>
                    <dd>
                        <Input
                            key={issue.assignee ?? ''}
                            defaultValue={issue.assignee ?? ''}
                            placeholder='Any agent'
                            className='h-9'
                            aria-label='Assignee'
                            onBlur={(e) => {
                                const next = e.target.value.trim() || null;
                                if (next !== issue.assignee) patch({ assignee: next });
                            }}
                        />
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
                        {issue.blockedBy.length > 0 && (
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
                                        <button
                                            type='button'
                                            aria-label={`Stop waiting on ${b}`}
                                            onClick={() => blockers.mutate({ add: false, key: b })}
                                            className='border-l border-line px-1 text-ink-3 hover:text-bad'
                                        >
                                            <X className='size-3' />
                                        </button>
                                    </span>
                                ))}
                            </div>
                        )}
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
                    </dd>
                    {issue.sourceRef && (
                        <>
                            <dt className='text-ink-3'>Source</dt>
                            <dd className='truncate font-mono text-xs text-ink-2'>{issue.sourceRef}</dd>
                        </>
                    )}
                </dl>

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
                        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && reply.trim()) comment.mutate(reply.trim());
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
        </>
    );
}
