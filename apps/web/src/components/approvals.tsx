/** Inbox approvals section (T26): pending plan, agent, merge and budget requests. */

import { CheckCheck } from 'lucide-react';
import { useState } from 'react';
import {
    approvalKindLabel,
    approvalKindTone,
    approvalRequester,
    approvalStatusLabel,
    approvalSummary,
    canDecideApproval,
} from '@/lib/approvals';
import { relativeTime } from '@/lib/format';
import { useApprovals, useDecideApproval, useMe, useProjectPermissions } from '@/lib/hooks';
import { isInstanceAdmin } from '@/lib/permissions';
import type { Approval, ApprovalDecision } from '@/lib/types';
import { Badge, Button, Empty, Skeleton, Textarea } from './ui';

function ApprovalCard({ approval }: { approval: Approval }) {
    const access = useProjectPermissions(approval.project ?? undefined);
    const me = useMe();
    const decide = useDecideApproval();
    const [note, setNote] = useState('');
    const canDecide = canDecideApproval(approval, {
        canProject: (action) => access.can(action),
        isAdmin: isInstanceAdmin(me.data),
    });
    const requester = approvalRequester(approval);
    const busy = (decision: ApprovalDecision) =>
        decide.isPending && decide.variables?.id === approval.id && decide.variables?.decision === decision;
    const send = (decision: ApprovalDecision) => {
        const trimmed = note.trim();
        if (decision === 'revise' && !trimmed) return;
        decide.mutate(
            { id: approval.id, decision, ...(trimmed ? { note: trimmed } : {}) },
            { onSuccess: () => setNote('') }
        );
    };
    return (
        <article className='min-w-0 border-b border-line px-4 py-4 last:border-b-0 md:px-5'>
            <div className='flex min-w-0 flex-wrap items-center gap-2'>
                <Badge tone={approvalKindTone(approval.kind)}>{approvalKindLabel(approval.kind)}</Badge>
                <span className='min-w-0 truncate font-mono text-[12.5px] text-ink-2'>
                    {approval.project ?? 'global'} · {approval.subject}
                </span>
                <span className='ml-auto shrink-0 text-xs text-ink-3'>{relativeTime(approval.createdAt)}</span>
            </div>
            <p className='mt-1.5 text-[15px] leading-snug font-semibold text-ink [overflow-wrap:anywhere]'>
                {approvalSummary(approval)}
            </p>
            <p className='mt-1 text-[13px] text-ink-2 [overflow-wrap:anywhere]'>
                Requested by {requester ?? 'someone'}
                {approval.note ? ` · ${approval.note}` : ''}
            </p>
            {canDecide && (
                <div className='mt-3 space-y-2'>
                    <Textarea
                        rows={2}
                        value={note}
                        onChange={(event) => setNote(event.target.value)}
                        placeholder='Note for the requester (required to request changes)'
                        aria-label={`Decision note for approval ${approval.id}`}
                        className='min-h-14'
                    />
                    <div className='flex flex-wrap items-center gap-2'>
                        <Button
                            size='sm'
                            variant='primary'
                            busy={busy('approve')}
                            disabled={decide.isPending}
                            onClick={() => send('approve')}
                        >
                            Approve
                        </Button>
                        <Button
                            size='sm'
                            variant='danger'
                            busy={busy('reject')}
                            disabled={decide.isPending}
                            onClick={() => send('reject')}
                        >
                            Reject
                        </Button>
                        <Button
                            size='sm'
                            variant='secondary'
                            busy={busy('revise')}
                            disabled={decide.isPending || !note.trim()}
                            title={!note.trim() ? 'Add a note to request changes' : undefined}
                            onClick={() => send('revise')}
                        >
                            Revise
                        </Button>
                    </div>
                </div>
            )}
            {!canDecide && (
                <p className='mt-2 text-xs text-ink-3'>
                    You can view this approval but need approve permission to decide.
                </p>
            )}
        </article>
    );
}

export function ApprovalsSection() {
    const query = useApprovals('all');
    const rows = query.data ?? [];
    const pending = rows.filter((approval) => approval.status === 'pending');
    const recent = rows.filter((approval) => approval.status !== 'pending').slice(0, 5);
    if (query.isLoading) return <Skeleton className='mb-5 h-36' />;
    return (
        <section className='mb-6' aria-label='Approvals'>
            <div className='mb-2 flex items-center gap-2'>
                <h2 className='text-[17px] font-semibold tracking-[-0.01em] text-ink'>Approvals</h2>
                {pending.length > 0 && <Badge tone='wait'>{pending.length} pending</Badge>}
            </div>
            {query.error && <p className='mb-2 text-sm text-bad'>Could not load approvals: {query.error.message}</p>}
            {pending.length > 0 ? (
                <div className='rounded-2xl border border-line bg-surface'>
                    {pending.map((approval) => (
                        <ApprovalCard key={approval.id} approval={approval} />
                    ))}
                </div>
            ) : (
                <Empty icon={<CheckCheck className='size-7' />} title='No pending approvals'>
                    Plans, new agents, merges waiting for a person and budget overrides land here.
                </Empty>
            )}
            {recent.length > 0 && (
                <div className='mt-3 rounded-xl border border-line bg-surface px-4 py-3'>
                    <h3 className='mb-2 text-xs font-medium text-ink-3'>Recently decided</h3>
                    <ul className='space-y-1.5'>
                        {recent.map((approval) => (
                            <li key={approval.id} className='flex min-w-0 flex-wrap items-center gap-2 text-[13px]'>
                                <span className='text-ink-3'>#{approval.id}</span>
                                <span className='font-medium text-ink'>{approvalKindLabel(approval.kind)}</span>
                                <span className='min-w-0 truncate text-ink-2'>{approvalSummary(approval)}</span>
                                <span className='ml-auto shrink-0 text-xs text-ink-3'>
                                    {approvalStatusLabel(approval.status)}
                                    {approval.decidedBy ? ` · ${approval.decidedBy}` : ''}
                                    {approval.note ? ` · ${approval.note}` : ''}
                                </span>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </section>
    );
}

export function ApprovalCountBadge({ count }: { count: number }) {
    if (count <= 0) return null;
    return (
        <span
            className='tnum inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-wait px-1.5 text-[11px] font-semibold text-[oklch(0.25_0.05_80)]'
            title={`${count} pending approval${count === 1 ? '' : 's'}`}
        >
            {count}
        </span>
    );
}
