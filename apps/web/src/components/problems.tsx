/** The "needs you" cards, their action buttons and the full problem detail sheet. */

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, X } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import { useProblem, useProblemAction, useProjectPermissions } from '@/lib/hooks';
import { problemQuestionText } from '@/lib/needs-you';
import type { ProjectAction } from '@/lib/permissions';
import {
    canAnswerQuestion,
    conflictResolverPath,
    PROBLEM_ACTION_LABEL,
    problemIssuePath,
    problemKindLabel,
    problemTaskLabel,
    problemTone,
    questionAnswerUsesComment,
    visibleProblemActions,
} from '@/lib/problems';
import { toast } from '@/lib/toast';
import type { Problem, ProblemAction, ProblemDetail } from '@/lib/types';
import { Markdown } from './markdown';
import { Badge, Button, cx, IconButton, Input, SheetClose, SideSheet, Skeleton, Textarea } from './ui';

type ButtonVariant = 'primary' | 'secondary' | 'danger';

const linkButton: Record<ButtonVariant, string> = {
    primary:
        'border-transparent bg-accent text-accent-ink shadow-[0_1px_2px_oklch(0.2_0.02_260/0.18)] hover:brightness-110',
    secondary: 'border-line-strong bg-surface text-ink hover:bg-sunken',
    danger: 'border-line-strong bg-surface text-bad hover:border-bad/40 hover:bg-bad-soft',
};

function variantFor(problem: Pick<Problem, 'primary'>, action: ProblemAction): ButtonVariant {
    if (action === problem.primary) return 'primary';
    if (action === 'clean' || action === 'stop') return 'danger';
    return 'secondary';
}

function ActionButtons({
    problem,
    can,
    labels,
    showOpen = true,
    onOpen,
}: {
    problem: Pick<Problem, 'id' | 'project' | 'task' | 'actions' | 'primary' | 'kind'>;
    can: (action: ProjectAction) => boolean;
    labels?: Record<string, string>;
    showOpen?: boolean;
    onOpen?: () => void;
}) {
    const mutate = useProblemAction();
    const client = useQueryClient();
    const [answering, setAnswering] = useState(false);
    const [answer, setAnswer] = useState('');
    const [capOpen, setCapOpen] = useState(false);
    const [capAmount, setCapAmount] = useState('');
    const comment = useMutation({
        mutationFn: (text: string) => api.comment(problem.project, problem.task, text),
        onSuccess: () => {
            toast('Answer sent');
            setAnswer('');
            setAnswering(false);
            void client.invalidateQueries();
        },
        onError: (error) => toast(error.message, true),
    });
    const actions = visibleProblemActions(problem, can).filter((action) => showOpen || action !== 'open');
    if (!actions.length) return null;
    const question = questionAnswerUsesComment(problem);
    const canReply = question ? canAnswerQuestion(can) : actions.includes('answer');
    const replyOpen = question ? actions.includes('answer') && canReply : answering;
    const cap = Number(capAmount);
    const capValid = Number.isFinite(cap) && cap > 0;

    const labelOf = (action: ProblemAction) => labels?.[action] ?? PROBLEM_ACTION_LABEL[action];
    const go = (action: ProblemAction, note?: string, amount?: number) => {
        mutate.mutate({ id: problem.id, action, note, amount, label: labelOf(action) });
    };

    return (
        <div className='min-w-0'>
            <div className='flex flex-wrap items-center gap-2'>
                {actions.map((action) => {
                    const variant = variantFor(problem, action);
                    const busy = mutate.isPending && mutate.variables?.action === action;
                    if (action === 'resolve') {
                        return (
                            <a
                                key={action}
                                href={conflictResolverPath(problem)}
                                className={cx(
                                    'inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border px-3 text-[13px] font-medium whitespace-nowrap transition-[background,filter,border-color,color] select-none',
                                    linkButton[variant]
                                )}
                            >
                                {labelOf(action)}
                            </a>
                        );
                    }
                    return (
                        <Button
                            key={action}
                            size='sm'
                            variant={variant}
                            busy={busy}
                            onClick={() => {
                                if (action === 'open') {
                                    onOpen?.();
                                    return;
                                }
                                if (action === 'answer') {
                                    setAnswering(question ? true : (value) => !value);
                                    return;
                                }
                                if (action === 'raise-cap') {
                                    setCapOpen((open) => !open);
                                    return;
                                }
                                go(action);
                            }}
                        >
                            {labelOf(action)}
                        </Button>
                    );
                })}
            </div>
            {replyOpen && actions.includes('answer') && canReply && (
                <form
                    className='mt-2 flex flex-col gap-2 sm:flex-row sm:items-end'
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (!answer.trim()) return;
                        if (question) {
                            comment.mutate(answer.trim());
                            return;
                        }
                        go('answer', answer.trim());
                        setAnswer('');
                        setAnswering(false);
                    }}
                >
                    <Textarea
                        rows={2}
                        value={answer}
                        onChange={(event) => setAnswer(event.target.value)}
                        placeholder={
                            question
                                ? 'Reply to the agent — it resumes in the same worktree'
                                : 'Your answer for the agent'
                        }
                        aria-label='Answer'
                        className='min-h-16 min-w-0 flex-1'
                    />
                    <Button
                        size='sm'
                        type='submit'
                        variant='primary'
                        disabled={!answer.trim() || (question && comment.isPending)}
                        busy={question ? comment.isPending : mutate.isPending && mutate.variables?.action === 'answer'}
                    >
                        Send answer
                    </Button>
                </form>
            )}
            {capOpen && actions.includes('raise-cap') && (
                <form
                    className='mt-2 flex flex-col gap-2 sm:flex-row sm:items-end'
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (!capValid) return;
                        go('raise-cap', undefined, cap);
                        setCapAmount('');
                        setCapOpen(false);
                    }}
                >
                    <Input
                        type='number'
                        min='0.01'
                        step='0.01'
                        inputMode='decimal'
                        value={capAmount}
                        onChange={(event) => setCapAmount(event.target.value)}
                        placeholder='New monthly cap (USD)'
                        aria-label='New monthly cap (USD)'
                        className='h-9 min-w-0 flex-1 sm:max-w-56'
                    />
                    <Button
                        size='sm'
                        type='submit'
                        variant='primary'
                        disabled={!capValid}
                        busy={mutate.isPending && mutate.variables?.action === 'raise-cap'}
                    >
                        Save cap
                    </Button>
                </form>
            )}
        </div>
    );
}

export function ProblemCard({ problem }: { problem: Problem }) {
    const access = useProjectPermissions(problem.project);
    const [detailOpen, setDetailOpen] = useState(false);
    const since = relativeTime(problem.since ?? undefined);
    return (
        <article className='min-w-0 border-b border-line px-4 py-4 last:border-b-0 md:px-5'>
            <div className='flex min-w-0 flex-wrap items-center gap-2'>
                <Badge tone={problemTone(problem.kind)}>{problemKindLabel(problem.kind)}</Badge>
                <span className='min-w-0 truncate font-mono text-[12.5px] text-ink-2'>
                    {problem.project} · {problemTaskLabel(problem)}
                </span>
                {since && <span className='ml-auto shrink-0 text-xs text-ink-3'>{since}</span>}
            </div>
            <button
                type='button'
                onClick={() => setDetailOpen(true)}
                className='mt-1.5 block w-full text-left text-[15px] leading-snug font-semibold text-ink [overflow-wrap:anywhere] hover:underline'
            >
                {problem.headline}
            </button>
            <p className='mt-1 max-w-[72ch] text-sm text-ink-2 [overflow-wrap:anywhere]'>{problem.summary}</p>
            {problem.kind === 'question' && problemQuestionText(problem) && (
                <p className='mt-2 max-w-[72ch] rounded-lg border border-line bg-wait-soft px-3 py-2 text-sm text-ink [overflow-wrap:anywhere]'>
                    <span className='font-medium text-warn-ink'>Question:</span> {problemQuestionText(problem)}
                </p>
            )}
            {problem.next && (
                <p className='mt-1 max-w-[72ch] text-sm text-ink-2 [overflow-wrap:anywhere]'>
                    <span className='font-medium text-ink'>Next:</span> {problem.next}
                </p>
            )}
            {problem.warning && (
                <p className='mt-2 rounded-lg border border-line bg-wait-soft px-3 py-2 text-[13px] text-warn-ink [overflow-wrap:anywhere]'>
                    {problem.warning}
                </p>
            )}
            {problem.kind !== 'question' && problem.excerpt && (
                <pre className='mt-2 max-h-28 max-w-full overflow-auto rounded-lg border border-line bg-sunken px-3 py-2 font-mono text-[12px] leading-relaxed whitespace-pre-wrap text-ink-2 [overflow-wrap:anywhere]'>
                    {problem.excerpt}
                </pre>
            )}
            <div className='mt-2.5'>
                <ActionButtons problem={problem} can={access.can} onOpen={() => setDetailOpen(true)} />
            </div>
            <ProblemDetailSheet id={problem.id} open={detailOpen} onOpenChange={setDetailOpen} />
        </article>
    );
}

function runFileNames(detail: ProblemDetail): string[] {
    const labels = detail.sections.map((section) => section.label.toLowerCase());
    const files: string[] = [];
    if (labels.some((label) => label.includes('verify.md'))) files.push('verify.md');
    if (labels.some((label) => label.includes("agent's notes")) || detail.question) files.push('notes.md');
    if (detail.hasRun) files.push('diff.patch', 'brief.md');
    return files;
}

function DetailBody({ detail }: { detail: ProblemDetail }) {
    const access = useProjectPermissions(detail.project);
    const issuePath = problemIssuePath(detail);
    const files = detail.runId ? runFileNames(detail) : [];
    return (
        <>
            <div className='flex min-w-0 flex-wrap items-center gap-2'>
                <Badge tone={problemTone(detail.kind)}>{problemKindLabel(detail.kind)}</Badge>
                <span className='min-w-0 truncate font-mono text-[12.5px] text-ink-2'>
                    {detail.project} · {problemTaskLabel(detail)}
                </span>
            </div>
            <h2 className='mt-2 text-[20px] leading-snug font-semibold tracking-[-0.015em] text-ink [overflow-wrap:anywhere]'>
                {detail.headline}
            </h2>
            <p className='mt-2 text-sm text-ink-2 [overflow-wrap:anywhere]'>{detail.summary}</p>
            {detail.kind === 'question' && problemQuestionText(detail) && (
                <p className='mt-3 max-w-[72ch] rounded-lg border border-line bg-wait-soft px-3 py-2 text-sm text-ink [overflow-wrap:anywhere]'>
                    <span className='font-medium text-warn-ink'>Question:</span> {problemQuestionText(detail)}
                </p>
            )}
            {detail.next && (
                <div className='mt-3 rounded-xl border border-line bg-sunken px-3 py-2 text-sm text-ink-2'>
                    <span className='font-medium text-ink'>Next step:</span>{' '}
                    <span className='[overflow-wrap:anywhere]'>{detail.next}</span>
                </div>
            )}
            {detail.warning && (
                <p className='mt-3 rounded-lg border border-line bg-wait-soft px-3 py-2 text-[13px] text-warn-ink [overflow-wrap:anywhere]'>
                    {detail.warning}
                </p>
            )}
            {detail.blocked && (
                <div className='mt-3 rounded-lg border border-line bg-wait-soft px-3 py-2 text-[13px] text-warn-ink'>
                    <span className='font-medium'>Blocked:</span>{' '}
                    <span className='[overflow-wrap:anywhere]'>{detail.blocked.reason}</span>
                </div>
            )}

            <div className='mt-4'>
                <ActionButtons problem={detail} can={access.can} labels={detail.labels} showOpen={false} />
            </div>

            <div className='mt-3 flex flex-wrap items-center gap-2 text-[13px]'>
                {issuePath && (
                    <a
                        href={issuePath}
                        className='inline-flex h-8 items-center gap-1 rounded-lg border border-line-strong bg-surface px-3 font-medium text-ink hover:bg-sunken'
                    >
                        Open issue
                    </a>
                )}
                {detail.runId &&
                    files.map((name) => (
                        <a
                            key={name}
                            href={`/api/runs/${detail.runId}/files/${encodeURIComponent(name)}`}
                            target='_blank'
                            rel='noreferrer'
                            className='inline-flex h-8 items-center gap-1 rounded-lg border border-line px-2.5 font-mono text-[12px] text-ink-2 hover:bg-sunken hover:text-ink'
                        >
                            {name}
                            <ExternalLink className='size-3' />
                        </a>
                    ))}
            </div>

            <div className='mt-5 space-y-5'>
                {detail.sections.map((section) => (
                    <section key={`${section.label}\u0000${section.text}`} className='min-w-0'>
                        <h3 className='mb-1.5 text-[13px] font-semibold text-ink-2'>{section.label}</h3>
                        {section.kind === 'code' ? (
                            <pre className='max-h-[55dvh] max-w-full overflow-auto rounded-lg border border-line bg-sunken p-3 font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap text-ink-2 [overflow-wrap:anywhere]'>
                                {section.text}
                            </pre>
                        ) : (
                            <Markdown text={section.text} className='max-w-none text-ink-2' />
                        )}
                    </section>
                ))}
            </div>
        </>
    );
}

export function ProblemDetailSheet({
    id,
    open,
    onOpenChange,
}: {
    id: string | undefined;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const query = useProblem(id, open);
    const detail = query.data;
    return (
        <SideSheet open={open} onOpenChange={onOpenChange} label={detail?.headline ?? 'Problem'}>
            <div className='flex min-w-0 items-center gap-2 border-b border-line px-4 py-3 pt-[max(12px,env(safe-area-inset-top))] md:px-5'>
                <span className='truncate text-sm font-medium text-ink'>Problem</span>
                {detail && (
                    <span className='min-w-0 truncate font-mono text-xs text-ink-3'>
                        {detail.project} · {problemTaskLabel(detail)}
                    </span>
                )}
                <SheetClose asChild>
                    <IconButton label='Close' className='ml-auto'>
                        <X className='size-[18px]' />
                    </IconButton>
                </SheetClose>
            </div>
            <div className='min-h-0 flex-1 overflow-y-auto px-4 py-4 pb-[max(20px,env(safe-area-inset-bottom))] md:px-5'>
                {query.isLoading && (
                    <div className='space-y-3'>
                        <Skeleton className='h-6 w-40' />
                        <Skeleton className='h-8 w-3/4' />
                        <Skeleton className='h-32' />
                    </div>
                )}
                {!query.isLoading && !detail && (
                    <div className='space-y-2'>
                        <p className='text-sm text-ink-2'>
                            {query.error?.message ?? 'This problem is no longer waiting.'}
                        </p>
                        <SheetClose asChild>
                            <Button size='sm'>Close</Button>
                        </SheetClose>
                    </div>
                )}
                {detail && <DetailBody detail={detail} />}
            </div>
        </SideSheet>
    );
}
