/** Conflict resolver: list unmerged files, inspect ours/theirs/result and save or pick a side. */

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { AlertTriangle, ArrowLeft, Check, GitMerge } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Badge, Button, cx, Skeleton, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { keys, useConflictFile, useConflictStatus, useProjectPermissions } from '@/lib/hooks';
import { problemIssuePath } from '@/lib/problems';
import { toast } from '@/lib/toast';
import type { ConflictResolution, ConflictStatus } from '@/lib/types';

type Tab = 'ours' | 'theirs' | 'result';
const TABS: { id: Tab; label: string }[] = [
    { id: 'ours', label: 'Task (ours)' },
    { id: 'theirs', label: 'Base (theirs)' },
    { id: 'result', label: 'Result' },
];

const preClass =
    'max-h-[50dvh] min-h-32 overflow-auto rounded-xl border border-line bg-sunken p-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap text-ink-2 [overflow-wrap:anywhere]';

function Side({ label, sub, text, deleted }: { label: string; sub?: string; text: string | null; deleted: string }) {
    return (
        <div className='min-w-0'>
            <div className='mb-1.5 flex min-w-0 flex-wrap items-baseline gap-x-2'>
                <h4 className='text-[13px] font-semibold text-ink'>{label}</h4>
                {sub && <span className='min-w-0 truncate font-mono text-[11px] text-ink-3'>{sub}</span>}
            </div>
            {text === null ? (
                <p className='rounded-xl border border-dashed border-line-strong bg-sunken px-3 py-4 text-[13px] text-ink-3'>
                    {deleted}
                </p>
            ) : (
                <pre className={preClass}>{text}</pre>
            )}
        </div>
    );
}

export function ConflictsPage() {
    const { name, key } = useParams({ strict: false }) as { name: string; key: string };
    const client = useQueryClient();
    const access = useProjectPermissions(name);
    const canMutate = access.can('run');
    const statusQuery = useConflictStatus(name, key);
    const status = statusQuery.data;
    const [selectedPath, setSelectedPath] = useState<string | null>(null);
    const [tab, setTab] = useState<Tab>('result');
    const [result, setResult] = useState('');

    useEffect(() => {
        if (!status?.merging) {
            setSelectedPath(null);
            return;
        }
        if (selectedPath && status.files.some((file) => file.path === selectedPath)) return;
        setSelectedPath(status.files[0]?.path ?? null);
    }, [status, selectedPath]);

    const fileQuery = useConflictFile(name, key, selectedPath ?? undefined, Boolean(status?.merging && selectedPath));
    const file = fileQuery.data;

    useEffect(() => {
        if (!file) return;
        setResult(file.working ?? file.ours ?? file.theirs ?? '');
        setTab('result');
    }, [file]);

    const refresh = () => {
        void client.invalidateQueries();
    };

    const acceptStatus = (next: ConflictStatus) => {
        client.setQueryData(keys.conflicts(name, key), next);
    };

    const startMutation = useMutation({
        mutationFn: () => api.startConflict(name, key),
        onSuccess: (next) => {
            acceptStatus(next);
            toast(next.clean ? 'Base merged cleanly — no conflicts' : 'Conflict resolution started');
            refresh();
        },
        onError: (error) => toast(error.message, true),
    });

    const resolveMutation = useMutation({
        mutationFn: (input: { path: string; resolution: ConflictResolution; content?: string }) =>
            api.resolveConflict(name, key, input.path, {
                resolution: input.resolution,
                ...(input.content === undefined ? {} : { content: input.content }),
            }),
        onSuccess: (next, input) => {
            acceptStatus(next);
            toast(
                input.resolution === 'ours'
                    ? `Kept task version of ${input.path}`
                    : input.resolution === 'theirs'
                      ? `Kept base version of ${input.path}`
                      : input.resolution === 'delete'
                        ? `Deleted ${input.path}`
                        : `Saved ${input.path}`
            );
            refresh();
        },
        onError: (error) => toast(error.message, true),
    });

    const finishMutation = useMutation({
        mutationFn: (next: 'merge' | 'verify') => api.finishConflict(name, key, { next }),
        onSuccess: (next, choice) => {
            acceptStatus(next);
            toast(choice === 'merge' ? 'Conflicts resolved — merging' : 'Conflicts resolved — re-verifying');
            refresh();
        },
        onError: (error) => toast(error.message, true),
    });

    const abortMutation = useMutation({
        mutationFn: () => api.abortConflict(name, key),
        onSuccess: (next) => {
            acceptStatus(next);
            toast('Conflict resolution aborted');
            refresh();
        },
        onError: (error) => toast(error.message, true),
    });

    const back = problemIssuePath({ project: name, task: key }) ?? '/';

    if (statusQuery.isLoading) {
        return (
            <div className='mx-auto w-full max-w-5xl space-y-4 px-4 py-6 md:px-6 md:py-8'>
                <Skeleton className='h-8 w-56' />
                <Skeleton className='h-24' />
                <Skeleton className='h-72' />
            </div>
        );
    }

    if (!status) {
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
                <div className='rounded-2xl border border-line bg-surface px-5 py-4'>
                    <p className='text-sm text-ink-2'>
                        {statusQuery.error?.message ?? 'There is nothing to resolve for this task right now.'}
                    </p>
                    <a href={back} className='mt-3 inline-flex text-sm font-medium text-accent hover:underline'>
                        Back to the task
                    </a>
                </div>
            </div>
        );
    }

    const busy =
        resolveMutation.isPending || startMutation.isPending || finishMutation.isPending || abortMutation.isPending;
    const canEditResult = Boolean(file && !file.binary && !file.too_big && canMutate && !busy);
    const panelClass = (id: Tab) => cx('min-w-0', tab === id ? 'block' : 'hidden', 'md:block');

    const resolve = (path: string, resolution: ConflictResolution, content?: string) => {
        if (!canMutate) return;
        resolveMutation.mutate({ path, resolution, content });
    };

    return (
        <div className='mx-auto w-full max-w-5xl px-4 py-6 md:px-6 md:py-8'>
            <header className='mb-5 min-w-0'>
                <a href={back} className='inline-flex items-center gap-1.5 text-[13px] text-ink-2 hover:text-ink'>
                    <ArrowLeft className='size-3.5' />
                    Back to {key}
                </a>
                <p className='mt-2 font-mono text-[13px] text-ink-3'>
                    {name} · {key}
                </p>
                <h1 className='mt-1 flex flex-wrap items-center gap-2 text-[26px] font-semibold tracking-[-0.02em] text-ink'>
                    Resolve conflicts
                    <GitMerge className='size-5 text-ink-3' />
                </h1>
            </header>

            <div className='space-y-4'>
                {status.base_dirty && (
                    <p className='flex items-start gap-2 rounded-xl border border-line bg-wait-soft px-3 py-2 text-[13px] text-warn-ink'>
                        <AlertTriangle className='mt-0.5 size-4 shrink-0' />
                        The main checkout has uncommitted changes; merging will wait until it is clean. Conflict
                        resolution only touches the task worktree.
                    </p>
                )}

                <section className='rounded-2xl border border-line bg-surface p-4 md:p-5'>
                    <div className='flex flex-wrap items-center gap-2'>
                        <Badge tone={status.merging ? 'merge' : 'idle'}>
                            {status.merging ? 'Merge in progress' : 'Not merging yet'}
                        </Badge>
                        <span className='font-mono text-[12.5px] text-ink-2'>
                            {status.branch || '(detached)'} ← {status.base}
                        </span>
                        {status.merging && (
                            <span className='tnum ml-auto text-xs text-ink-3'>
                                {status.files.length} unresolved · {status.resolved.length} resolved
                            </span>
                        )}
                    </div>
                    <p className='mt-2 break-all font-mono text-[11.5px] text-ink-3'>{status.worktree}</p>
                    {!status.merging && (
                        <div className='mt-3 flex flex-wrap items-center gap-2'>
                            <Button
                                variant='primary'
                                icon={<GitMerge className='size-4' />}
                                busy={startMutation.isPending}
                                disabled={!canMutate || busy}
                                onClick={() => startMutation.mutate()}
                            >
                                Start resolving
                            </Button>
                            {!access.loading && !canMutate && (
                                <span className='text-[13px] text-ink-3'>
                                    Only project members can resolve conflicts.
                                </span>
                            )}
                        </div>
                    )}
                    {status.merging && (
                        <div className='mt-3 flex flex-wrap items-center gap-2'>
                            <Button
                                variant='danger'
                                size='sm'
                                busy={abortMutation.isPending}
                                disabled={!canMutate || busy}
                                onClick={() => {
                                    if (!canMutate) return;
                                    if (window.confirm('Abort conflict resolution and restore the branch?')) {
                                        abortMutation.mutate();
                                    }
                                }}
                            >
                                Abort
                            </Button>
                            {!access.loading && !canMutate && (
                                <span className='text-[13px] text-ink-3'>
                                    Read-only: only project members can resolve conflicts.
                                </span>
                            )}
                        </div>
                    )}
                </section>

                {!status.merging && (
                    <section className='rounded-2xl border border-line bg-surface p-4 md:p-5'>
                        <h2 className='text-[15px] font-semibold text-ink'>Predicted conflicts</h2>
                        {status.predicted.length ? (
                            <ul className='mt-2 divide-y divide-line overflow-hidden rounded-xl border border-line bg-bg'>
                                {status.predicted.map((path) => (
                                    <li key={path} className='px-3 py-2 font-mono text-[12.5px] break-all text-ink-2'>
                                        {path}
                                    </li>
                                ))}
                            </ul>
                        ) : (
                            <p className='mt-1 text-sm text-ink-3'>
                                No conflicting files are predicted. Start resolving to merge the base into the branch.
                            </p>
                        )}
                        {status.dirty && (
                            <div className='mt-3'>
                                <p className='text-[13px] font-medium text-ink-2'>
                                    Uncommitted work in the task worktree
                                </p>
                                <pre className={cx(preClass, 'mt-1.5')}>{status.dirty}</pre>
                                <p className='mt-1 text-xs text-ink-3'>
                                    Starting resolution commits this as a work-in-progress commit first.
                                </p>
                            </div>
                        )}
                    </section>
                )}

                {status.merging && (
                    <div className='grid min-w-0 gap-4 lg:grid-cols-[230px_minmax(0,1fr)]'>
                        <aside className='min-w-0 rounded-2xl border border-line bg-surface p-3'>
                            <h2 className='px-1 text-[13px] font-semibold text-ink-2'>Files</h2>
                            {status.files.length ? (
                                <ul className='mt-1.5 space-y-1'>
                                    {status.files.map((item) => (
                                        <li key={item.path}>
                                            <button
                                                type='button'
                                                onClick={() => setSelectedPath(item.path)}
                                                aria-current={selectedPath === item.path ? 'true' : undefined}
                                                className={cx(
                                                    'flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left font-mono text-[12px] break-all',
                                                    selectedPath === item.path
                                                        ? 'bg-accent-soft font-medium text-ink'
                                                        : 'text-ink-2 hover:bg-sunken'
                                                )}
                                            >
                                                <span className='min-w-0 flex-1'>{item.path}</span>
                                                {item.markers > 0 && (
                                                    <span className='tnum shrink-0 rounded bg-merge-soft px-1.5 text-[11px] text-merge'>
                                                        {item.markers} marker{item.markers === 1 ? '' : 's'}
                                                    </span>
                                                )}
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            ) : (
                                <p className='mt-1.5 px-1 text-[13px] text-done'>All files resolved.</p>
                            )}
                            {status.resolved.length > 0 && (
                                <>
                                    <h3 className='mt-3 px-1 text-[12px] font-semibold text-ink-3'>Resolved</h3>
                                    <ul className='mt-1 space-y-1'>
                                        {status.resolved.map((path) => (
                                            <li
                                                key={path}
                                                className='flex min-w-0 items-start gap-1.5 px-2 py-1 font-mono text-[12px] break-all text-ink-3'
                                            >
                                                <Check className='mt-0.5 size-3.5 shrink-0 text-done' />
                                                <span className='min-w-0 flex-1'>{path}</span>
                                            </li>
                                        ))}
                                    </ul>
                                </>
                            )}
                        </aside>

                        <section className='min-w-0 space-y-3'>
                            {selectedPath && fileQuery.isLoading && <Skeleton className='h-64' />}
                            {selectedPath && fileQuery.error && (
                                <p className='rounded-xl border border-line bg-bad-soft px-3 py-2 text-sm text-bad'>
                                    {fileQuery.error.message}
                                </p>
                            )}
                            {selectedPath && file && (
                                <>
                                    <div className='flex flex-wrap items-center gap-2'>
                                        <h2 className='min-w-0 font-mono text-[13px] font-medium break-all text-ink'>
                                            {file.path}
                                        </h2>
                                        {file.binary && <Badge tone='wait'>Binary</Badge>}
                                        {file.too_big && <Badge tone='wait'>Too large to edit</Badge>}
                                        {file.markers > 0 && (
                                            <Badge tone='merge'>
                                                {file.markers} marker{file.markers === 1 ? '' : 's'}
                                            </Badge>
                                        )}
                                    </div>

                                    <div
                                        className='flex gap-1 rounded-xl border border-line bg-sunken p-1 md:hidden'
                                        role='tablist'
                                        aria-label='File views'
                                    >
                                        {TABS.map((item) => (
                                            <button
                                                key={item.id}
                                                type='button'
                                                role='tab'
                                                aria-selected={tab === item.id}
                                                onClick={() => setTab(item.id)}
                                                className={cx(
                                                    'flex-1 rounded-lg px-2 py-1.5 text-[12.5px] font-medium',
                                                    tab === item.id ? 'bg-surface text-ink shadow-sm' : 'text-ink-3'
                                                )}
                                            >
                                                {item.label}
                                            </button>
                                        ))}
                                    </div>

                                    <div className='grid min-w-0 gap-3 md:grid-cols-3'>
                                        <div className={panelClass('ours')}>
                                            <Side
                                                label='Task (ours)'
                                                sub={status.branch ?? undefined}
                                                text={file.ours}
                                                deleted='The task deleted this file.'
                                            />
                                        </div>
                                        <div className={panelClass('theirs')}>
                                            <Side
                                                label='Base (theirs)'
                                                sub={status.base}
                                                text={file.theirs}
                                                deleted='The base deleted this file.'
                                            />
                                        </div>
                                        <div className={panelClass('result')}>
                                            <div className='mb-1.5 flex min-w-0 flex-wrap items-baseline gap-x-2'>
                                                <h4 className='text-[13px] font-semibold text-ink'>Result</h4>
                                                <span className='text-[11px] text-ink-3'>editable working copy</span>
                                            </div>
                                            {file.binary ? (
                                                <p className='rounded-xl border border-dashed border-line-strong bg-sunken px-3 py-4 text-[13px] text-ink-2'>
                                                    Binary file — choose Keep task, Keep base or Delete.
                                                </p>
                                            ) : (
                                                <>
                                                    {file.too_big && (
                                                        <p className='mb-1.5 rounded-lg border border-line bg-wait-soft px-2.5 py-1.5 text-[12px] text-warn-ink'>
                                                            Over 400 KB: editing here is disabled. Keep a side, delete,
                                                            or edit in the worktree.
                                                        </p>
                                                    )}
                                                    <Textarea
                                                        value={result}
                                                        onChange={(event) => setResult(event.target.value)}
                                                        disabled={!canEditResult}
                                                        readOnly={!canMutate}
                                                        rows={16}
                                                        spellCheck={false}
                                                        aria-label={`Result for ${file.path}`}
                                                        className='min-h-[42dvh] font-mono text-[12px] leading-relaxed'
                                                    />
                                                </>
                                            )}
                                        </div>
                                    </div>

                                    <div className='flex flex-wrap items-center gap-2'>
                                        <Button
                                            size='sm'
                                            variant='secondary'
                                            busy={
                                                resolveMutation.isPending &&
                                                resolveMutation.variables?.resolution === 'ours'
                                            }
                                            disabled={!canMutate || busy}
                                            onClick={() => resolve(file.path, 'ours')}
                                        >
                                            Keep task
                                        </Button>
                                        <Button
                                            size='sm'
                                            variant='secondary'
                                            busy={
                                                resolveMutation.isPending &&
                                                resolveMutation.variables?.resolution === 'theirs'
                                            }
                                            disabled={!canMutate || busy}
                                            onClick={() => resolve(file.path, 'theirs')}
                                        >
                                            Keep base
                                        </Button>
                                        <Button
                                            size='sm'
                                            variant='primary'
                                            busy={
                                                resolveMutation.isPending &&
                                                resolveMutation.variables?.resolution === 'content'
                                            }
                                            disabled={!canEditResult}
                                            onClick={() => resolve(file.path, 'content', result)}
                                        >
                                            Save
                                        </Button>
                                        <Button
                                            size='sm'
                                            variant='danger'
                                            busy={
                                                resolveMutation.isPending &&
                                                resolveMutation.variables?.resolution === 'delete'
                                            }
                                            disabled={!canMutate || busy}
                                            onClick={() => resolve(file.path, 'delete')}
                                        >
                                            Delete
                                        </Button>
                                    </div>
                                </>
                            )}

                            {!selectedPath && status.files.length === 0 && (
                                <div className='rounded-2xl border border-line bg-surface p-4'>
                                    <p className='text-sm text-done'>
                                        All conflicts are resolved. Finish the merge now.
                                    </p>
                                </div>
                            )}

                            <div className='rounded-2xl border border-line bg-surface p-4'>
                                <div className='flex flex-wrap items-center gap-2'>
                                    <Button
                                        variant='primary'
                                        busy={finishMutation.isPending && finishMutation.variables === 'merge'}
                                        disabled={!canMutate || busy || status.files.length > 0}
                                        onClick={() => finishMutation.mutate('merge')}
                                    >
                                        Finish and merge
                                    </Button>
                                    <Button
                                        variant='secondary'
                                        busy={finishMutation.isPending && finishMutation.variables === 'verify'}
                                        disabled={!canMutate || busy || status.files.length > 0}
                                        onClick={() => finishMutation.mutate('verify')}
                                    >
                                        Finish and re-verify
                                    </Button>
                                </div>
                                <p className='mt-2 text-[12.5px] text-ink-3'>
                                    {status.files.length > 0
                                        ? 'Resolve every file before finishing.'
                                        : 'Finish commits the merge. Then merge into the base or send the branch for verification.'}
                                </p>
                            </div>
                        </section>
                    </div>
                )}
            </div>
        </div>
    );
}
