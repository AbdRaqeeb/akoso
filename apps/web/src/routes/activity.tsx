import { useQuery } from '@tanstack/react-query';
import { Activity as ActivityIcon } from 'lucide-react';
import { useState } from 'react';
import { Chip, cx, Empty, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { clockTime } from '@/lib/format';
import type { ActivityEvent } from '@/lib/types';

const TONE_COLOR = { good: 'var(--done)', bad: 'var(--bad)', warn: 'var(--wait)', info: 'var(--ink-3)' } as const;
const TONES = ['good', 'bad', 'warn', 'info'] as const;

function dayLabel(iso: string): string {
    const d = new Date(iso);
    const today = new Date();
    const y = new Date();
    y.setDate(today.getDate() - 1);
    if (d.toDateString() === today.toDateString()) return 'Today';
    if (d.toDateString() === y.toDateString()) return 'Yesterday';
    return d.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
}

export function ActivityPage() {
    const [filter, setFilter] = useState<(typeof TONES)[number] | ''>('');
    const [limit, setLimit] = useState(120);
    const { data, isLoading } = useQuery({
        queryKey: ['activity'],
        queryFn: () => api.activity(undefined, 400),
        refetchInterval: 10_000,
    });
    const matching = (data?.events ?? []).filter((e) => !filter || e.tone === filter);
    const events = matching.slice(0, limit);
    const days: [string, ActivityEvent[]][] = [];
    for (const event of events) {
        const day = dayLabel(event.ts);
        const last = days[days.length - 1];
        if (last && last[0] === day) last[1].push(event);
        else days.push([day, [event]]);
    }
    return (
        <div className='mx-auto w-full max-w-3xl px-4 py-6 md:px-6 md:py-8'>
            <header className='mb-5'>
                <h1 className='text-[26px] font-semibold tracking-[-0.02em] text-ink'>Activity</h1>
                <p className='mt-1 text-sm text-ink-2'>Every pipeline milestone across your projects, newest first.</p>
            </header>
            <div className='mb-6 flex flex-wrap gap-2'>
                <Chip active={filter === ''} onClick={() => setFilter('')}>
                    Everything
                </Chip>
                {TONES.map((tone) => (
                    <Chip key={tone} active={filter === tone} onClick={() => setFilter(filter === tone ? '' : tone)}>
                        {tone}
                    </Chip>
                ))}
            </div>
            {isLoading && <Skeleton className='h-96' />}
            {!isLoading && !events.length && (
                <Empty icon={<ActivityIcon className='size-7' />} title='No activity yet' />
            )}
            <div className='space-y-8'>
                {days.map(([day, list]) => (
                    <section key={day}>
                        <h2 className='mb-1 text-[13px] font-semibold text-ink'>{day}</h2>
                        <ol>
                            {list.map((event) => (
                                <li key={`${event.ts}-${event.project}-${event.task}-${event.text}`}>
                                    <a
                                        href={`/?project=${encodeURIComponent(event.project)}&issue=${encodeURIComponent(event.task)}`}
                                        className='grid grid-cols-[52px_14px_1fr] items-start gap-3 rounded-lg px-2 py-2 hover:bg-sunken'
                                    >
                                        <span className='tnum pt-px text-[13px] text-ink-3'>{clockTime(event.ts)}</span>
                                        <span className='flex justify-center pt-[5px]'>
                                            <span
                                                className={cx(
                                                    'block h-3',
                                                    event.tone === 'info'
                                                        ? 'border-l border-dashed'
                                                        : event.tone === 'good'
                                                          ? 'w-[3px] rounded-full'
                                                          : 'w-[5px] border-x'
                                                )}
                                                style={
                                                    event.tone === 'good'
                                                        ? { background: TONE_COLOR.good }
                                                        : { borderColor: TONE_COLOR[event.tone] }
                                                }
                                            />
                                        </span>
                                        <span className='min-w-0'>
                                            <span className='text-[13px] text-ink-3'>{event.project} </span>
                                            <span className='font-mono text-[13px] font-medium text-ink'>
                                                {event.task}
                                            </span>
                                            <span
                                                className={cx(
                                                    'block text-sm [overflow-wrap:anywhere]',
                                                    event.tone === 'bad'
                                                        ? 'text-bad'
                                                        : event.tone === 'good'
                                                          ? 'text-ink'
                                                          : 'text-ink-2'
                                                )}
                                            >
                                                {event.text}
                                            </span>
                                        </span>
                                    </a>
                                </li>
                            ))}
                        </ol>
                    </section>
                ))}
            </div>
            {matching.length > events.length && (
                <div className='mt-6 flex justify-center'>
                    <button
                        type='button'
                        className='inline-flex h-10 items-center rounded-[10px] border border-line-strong px-4 text-sm font-medium text-ink hover:bg-sunken'
                        onClick={() => setLimit(limit + 200)}
                    >
                        Show more
                    </button>
                </div>
            )}
        </div>
    );
}
