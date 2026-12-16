/** External agent sessions running outside Akoso: read-only overview section and detail sheet. */

import { GitBranch, Radio, X } from 'lucide-react';
import { useState } from 'react';
import { clockTime, relativeTime, shortPath } from '@/lib/format';
import { useSession, useSessions } from '@/lib/hooks';
import type { SessionDetail, SessionEvent, SessionInfo } from '@/lib/types';
import { Markdown } from './markdown';
import { Badge, cx, IconButton, SheetClose, SideSheet, Skeleton, type Tone } from './ui';

function folderName(cwd: string): string {
    const parts = cwd.split(/[\\/]+/).filter(Boolean);
    return parts[parts.length - 1] ?? cwd;
}

function sessionTone(session: Pick<SessionInfo, 'busy' | 'live'>): Tone {
    if (session.busy) return 'live';
    if (session.live) return 'idle';
    return 'idle';
}

function statusLabel(session: Pick<SessionInfo, 'status'>): string {
    if (session.status === 'busy') return 'Busy';
    if (session.status === 'idle') return 'Idle';
    if (session.status === 'ended') return 'Ended';
    return session.status || 'unknown';
}

function compactCount(value: number): string {
    if (!value) return '0';
    if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}m`;
    if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
    return String(value);
}

function tokenSummary(session: Pick<SessionInfo, 'tokensIn' | 'tokensOut' | 'cacheRead'>): string {
    const parts = [`${compactCount(session.tokensIn)} in`, `${compactCount(session.tokensOut)} out`];
    if (session.cacheRead) parts.push(`${compactCount(session.cacheRead)} cached`);
    return parts.join(' · ');
}

function SessionRow({ session, onOpen }: { session: SessionInfo; onOpen: (id: string) => void }) {
    const label = session.project ?? folderName(session.cwd);
    const activity = session.lastTool || session.lastText;
    return (
        <button
            type='button'
            onClick={() => onOpen(session.id)}
            className='block w-full min-w-0 px-4 py-3 text-left hover:bg-sunken/60 md:px-5'
        >
            <div className='flex min-w-0 flex-wrap items-center gap-2'>
                <Badge tone={sessionTone(session)}>
                    {session.busy && <Radio className='size-3' />}
                    {statusLabel(session)}
                </Badge>
                <span className='min-w-0 truncate text-[13px] font-medium text-ink'>{label}</span>
                <span className='min-w-0 truncate font-mono text-[12px] text-ink-3'>{shortPath(session.cwd)}</span>
                {session.updated && (
                    <span className='ml-auto shrink-0 text-xs text-ink-3'>{relativeTime(session.updated)}</span>
                )}
            </div>
            <div className='mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-ink-3'>
                <span>{session.runnerName}</span>
                {session.model && <span className='truncate'>{session.model}</span>}
                {session.branch && (
                    <span className='inline-flex min-w-0 items-center gap-1 font-mono'>
                        <GitBranch className='size-3 shrink-0' />
                        <span className='truncate'>{session.branch}</span>
                    </span>
                )}
                {(session.tokensIn > 0 || session.tokensOut > 0) && (
                    <span className='tnum'>{tokenSummary(session)}</span>
                )}
            </div>
            {activity && (
                <p className='mt-1 line-clamp-2 text-[13px] text-ink-2 [overflow-wrap:anywhere]'>
                    {session.lastTool && <span className='font-mono text-xs text-ink-3'>tool · </span>}
                    {activity}
                </p>
            )}
        </button>
    );
}

function SessionGroup({
    title,
    hint,
    sessions,
    onOpen,
}: {
    title?: string;
    hint?: string;
    sessions: SessionInfo[];
    onOpen: (id: string) => void;
}) {
    if (!sessions.length) return null;
    return (
        <div className={title ? 'mt-4' : undefined}>
            {title && (
                <div className='mb-2'>
                    <h3 className='text-[13px] font-semibold text-ink-2'>{title}</h3>
                    {hint && <p className='mt-0.5 text-xs text-ink-3'>{hint}</p>}
                </div>
            )}
            <div className='divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface'>
                {sessions.map((session) => (
                    <SessionRow key={`${session.runner}:${session.id}`} session={session} onOpen={onOpen} />
                ))}
            </div>
        </div>
    );
}

/** Sessions discovered from runner CLIs on this machine; never attaches or controls them. */
export function SessionsSection({ project }: { project?: string }) {
    const query = useSessions(project);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const sessions = query.data?.sessions ?? [];
    const unregistered = query.data?.unregistered ?? [];
    const total = sessions.length + unregistered.length;

    return (
        <section aria-label='External agent sessions' className='mt-8'>
            <div className='mb-3 flex flex-wrap items-baseline gap-x-2 gap-y-1'>
                <h2 className='text-[15px] font-semibold text-ink'>Other agent sessions</h2>
                <span className='text-xs text-ink-3'>Read-only · running outside Akoso</span>
            </div>
            {query.isLoading ? (
                <Skeleton className='h-24' />
            ) : total ? (
                <>
                    <SessionGroup sessions={sessions} onOpen={setSelectedId} />
                    <SessionGroup
                        title='Unregistered folders'
                        hint='Sessions in git folders that are not registered projects.'
                        sessions={unregistered}
                        onOpen={setSelectedId}
                    />
                </>
            ) : (
                <div className='rounded-2xl border border-dashed border-line-strong px-5 py-5 text-sm text-ink-2'>
                    {query.error
                        ? `Could not read external sessions: ${query.error.message}`
                        : project
                          ? 'No external agent sessions are running in this project right now.'
                          : 'No external agent sessions are running right now.'}
                </div>
            )}
            <SessionDetailSheet id={selectedId} onOpenChange={(open) => !open && setSelectedId(null)} />
        </section>
    );
}

function EventRow({ event }: { event: SessionEvent }) {
    const role = event.role.toLowerCase();
    if (role === 'tool') {
        return (
            <li className='grid grid-cols-[44px_1fr] gap-2 rounded-lg bg-sunken/60 px-2 py-1.5'>
                <time className='tnum pt-0.5 text-xs text-ink-3' dateTime={event.ts || undefined}>
                    {clockTime(event.ts)}
                </time>
                <code className='min-w-0 font-mono text-[12.5px] text-ink-2 [overflow-wrap:anywhere]'>
                    {event.text}
                </code>
            </li>
        );
    }
    return (
        <li className='grid grid-cols-[44px_1fr] gap-2 px-2 py-1.5'>
            <time className='tnum pt-0.5 text-xs text-ink-3' dateTime={event.ts || undefined}>
                {clockTime(event.ts)}
            </time>
            <div className='min-w-0'>
                <span
                    className={cx(
                        'mb-0.5 block text-[11px] font-semibold tracking-wide uppercase',
                        role === 'user' ? 'text-accent' : 'text-ink-3'
                    )}
                >
                    {role === 'user' ? 'You' : role}
                </span>
                {role === 'assistant' ? (
                    <Markdown text={event.text} className='text-[13.5px] text-ink-2' />
                ) : (
                    <p className='text-[13.5px] text-ink-2 [overflow-wrap:anywhere]'>{event.text}</p>
                )}
            </div>
        </li>
    );
}

function eventKeys(events: SessionEvent[]): { key: string; event: SessionEvent }[] {
    const seen = new Map<string, number>();
    return events.map((event) => {
        const base = `${event.ts}|${event.role}|${event.text}`;
        const count = seen.get(base) ?? 0;
        seen.set(base, count + 1);
        return { key: `${base}|${count}`, event };
    });
}

function SessionDetailBody({ detail }: { detail: SessionDetail }) {
    const label = detail.project ?? folderName(detail.cwd) ?? detail.name;
    const events = detail.events ?? [];
    const rows = eventKeys(events);
    return (
        <div className='min-h-0 flex-1 overflow-y-auto px-4 py-4 pb-[max(20px,env(safe-area-inset-bottom))] md:px-5'>
            <div className='rounded-xl border border-line bg-sunken/60 px-3 py-2 text-xs text-ink-2'>
                Read-only: Akoso reads this session&apos;s transcript from disk and never attaches to or controls the
                process.
            </div>

            <dl className='mt-4 grid grid-cols-[92px_1fr] items-start gap-x-3 gap-y-2 rounded-2xl border border-line p-4 text-sm'>
                <dt className='text-ink-3'>Project</dt>
                <dd className='min-w-0 text-ink [overflow-wrap:anywhere]'>{detail.project ?? 'Unregistered folder'}</dd>
                <dt className='text-ink-3'>Runner</dt>
                <dd className='text-ink'>{detail.runnerName}</dd>
                <dt className='text-ink-3'>Status</dt>
                <dd>
                    <Badge tone={sessionTone(detail)}>{statusLabel(detail)}</Badge>
                </dd>
                {detail.model && (
                    <>
                        <dt className='text-ink-3'>Model</dt>
                        <dd className='min-w-0 text-ink [overflow-wrap:anywhere]'>{detail.model}</dd>
                    </>
                )}
                <dt className='text-ink-3'>Folder</dt>
                <dd className='min-w-0 font-mono text-xs text-ink-2 [overflow-wrap:anywhere]'>
                    {shortPath(detail.cwd) || '—'}
                </dd>
                {detail.branch && (
                    <>
                        <dt className='text-ink-3'>Branch</dt>
                        <dd className='min-w-0 font-mono text-xs text-ink-2 [overflow-wrap:anywhere]'>
                            {detail.branch}
                        </dd>
                    </>
                )}
                {detail.started && (
                    <>
                        <dt className='text-ink-3'>Started</dt>
                        <dd className='text-ink-2'>{new Date(detail.started).toLocaleString()}</dd>
                    </>
                )}
                {detail.updated && (
                    <>
                        <dt className='text-ink-3'>Updated</dt>
                        <dd className='text-ink-2'>{relativeTime(detail.updated)}</dd>
                    </>
                )}
                <dt className='text-ink-3'>Tokens</dt>
                <dd className='tnum text-ink-2'>{tokenSummary(detail)}</dd>
                {detail.pid ? (
                    <>
                        <dt className='text-ink-3'>PID</dt>
                        <dd className='tnum text-ink-2'>{detail.pid}</dd>
                    </>
                ) : null}
                <dt className='text-ink-3'>Session</dt>
                <dd className='min-w-0 font-mono text-[12px] text-ink-3 [overflow-wrap:anywhere]'>
                    {label} · {detail.id}
                </dd>
            </dl>

            <section className='mt-5'>
                <div className='mb-2 flex flex-wrap items-baseline gap-x-2'>
                    <h3 className='text-[15px] font-semibold text-ink'>Transcript</h3>
                    <span className='text-xs text-ink-3'>last {events.length} events</span>
                </div>
                {events.length ? (
                    <ol className='divide-y divide-line rounded-2xl border border-line bg-surface py-1'>
                        {rows.map((row) => (
                            <EventRow key={row.key} event={row.event} />
                        ))}
                    </ol>
                ) : (
                    <p className='text-sm text-ink-3'>No transcript events were found for this session.</p>
                )}
            </section>
        </div>
    );
}

export function SessionDetailSheet({ id, onOpenChange }: { id: string | null; onOpenChange: (open: boolean) => void }) {
    const open = Boolean(id);
    const query = useSession(id ?? undefined, open);
    const detail = query.data;
    return (
        <SideSheet open={open} onOpenChange={onOpenChange} label={detail ? `Session ${detail.name}` : 'Session'}>
            <div className='flex min-w-0 items-center gap-2 border-b border-line px-4 py-3 pt-[max(12px,env(safe-area-inset-top))] md:px-5'>
                <span className='truncate text-sm font-medium text-ink'>{detail?.name ?? 'Session'}</span>
                {detail && (
                    <span className='min-w-0 truncate font-mono text-xs text-ink-3'>
                        {detail.project ?? folderName(detail.cwd)} · {detail.runnerName}
                    </span>
                )}
                <SheetClose asChild>
                    <IconButton label='Close' className='ml-auto'>
                        <X className='size-[18px]' />
                    </IconButton>
                </SheetClose>
            </div>
            {query.isLoading && (
                <div className='space-y-3 p-5'>
                    <Skeleton className='h-6 w-40' />
                    <Skeleton className='h-32' />
                    <Skeleton className='h-48' />
                </div>
            )}
            {!query.isLoading && !detail && (
                <div className='p-6'>
                    <p className='text-sm text-ink-2'>
                        {query.error?.message ?? 'This session is no longer available.'}
                    </p>
                </div>
            )}
            {detail && <SessionDetailBody detail={detail} />}
        </SideSheet>
    );
}
