import { Link, Outlet, useRouterState } from '@tanstack/react-router';
import {
    Activity,
    FolderGit2,
    Inbox,
    KanbanSquare,
    LayoutDashboard,
    type LucideIcon,
    Monitor,
    Moon,
    Sun,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { RUN_ACTIVE } from '@/lib/format';
import { useIssues, useLiveUpdates, useProjects, useRuns } from '@/lib/hooks';
import { buildProblems } from '@/lib/problems';
import { Toaster } from '@/lib/toast';
import { cx } from './ui';

type Theme = 'system' | 'light' | 'dark';

interface NavEntry {
    to: string;
    label: string;
    icon: LucideIcon;
    /** Show the "needs you" count. */
    badge?: boolean;
}

const NAV: NavEntry[] = [
    { to: '/overview', label: 'Overview', icon: LayoutDashboard },
    { to: '/', label: 'Board', icon: KanbanSquare },
    { to: '/inbox', label: 'Needs you', icon: Inbox, badge: true },
    { to: '/activity', label: 'Activity', icon: Activity },
    { to: '/projects', label: 'Projects', icon: FolderGit2 },
];

function isActive(path: string, to: string): boolean {
    return to === '/' ? path === '/' : path === to || path.startsWith(`${to}/`);
}

function Mark() {
    return (
        <svg viewBox='0 0 32 32' className='size-7 shrink-0' aria-hidden>
            <rect width='32' height='32' rx='8' className='fill-ink' />
            <path
                d='M8 22V10M13 22V10M18 22V14M23 22V18'
                className='stroke-bg'
                strokeWidth='2.4'
                strokeLinecap='round'
            />
        </svg>
    );
}

function useTheme(): [Theme, (t: Theme) => void] {
    const [theme, setThemeState] = useState<Theme>(
        () => (document.documentElement.dataset.theme as Theme | undefined) ?? 'system'
    );
    const setTheme = (next: Theme) => {
        if (next === 'system') delete document.documentElement.dataset.theme;
        else document.documentElement.dataset.theme = next;
        try {
            if (next === 'system') localStorage.removeItem('alakoso-theme');
            else localStorage.setItem('alakoso-theme', next);
        } catch {
            /* private mode */
        }
        setThemeState(next);
    };
    return [theme, setTheme];
}

function ThemeSwitch() {
    const [theme, setTheme] = useTheme();
    const options = [
        ['system', Monitor, 'Match system'],
        ['light', Sun, 'Light'],
        ['dark', Moon, 'Dark'],
    ] as const;
    return (
        <fieldset className='m-0 inline-flex min-w-0 rounded-lg border border-line p-0.5' aria-label='Theme'>
            {options.map(([value, Icon, label]) => (
                <button
                    key={value}
                    type='button'
                    aria-pressed={theme === value}
                    title={label}
                    aria-label={label}
                    onClick={() => setTheme(value)}
                    className={cx(
                        'inline-flex size-7 items-center justify-center rounded-md text-ink-3 hover:text-ink',
                        theme === value && 'bg-surface text-ink shadow-[0_1px_2px_oklch(0.2_0.02_260/0.12)]'
                    )}
                >
                    <Icon className='size-3.5' />
                </button>
            ))}
        </fieldset>
    );
}

function LiveDot({ live }: { live: 'live' | 'polling' }) {
    return (
        <span
            className={cx('inline-flex items-center gap-1.5 text-xs', live === 'live' ? 'text-ink-3' : 'text-warn-ink')}
            title={
                live === 'live'
                    ? 'Updates arrive as they happen'
                    : 'Lost the live connection; checking every few seconds'
            }
        >
            <span className={cx('size-1.5 rounded-full', live === 'live' ? 'bg-done' : 'bg-wait')} />
            {live === 'live' ? 'Live' : 'Reconnecting'}
        </span>
    );
}

export function Shell() {
    const live = useLiveUpdates();
    const path = useRouterState().location.pathname;
    const projects = useProjects();
    const issues = useIssues();
    const runs = useRuns();

    const problems = useMemo(() => buildProblems(issues.data ?? [], runs.data ?? []), [issues.data, runs.data]);
    const running = useMemo(() => {
        const set = new Set<string>();
        for (const run of runs.data ?? []) if (RUN_ACTIVE.has(run.state)) set.add(run.project);
        return set;
    }, [runs.data]);
    const runningCount = (runs.data ?? []).filter((r) => RUN_ACTIVE.has(r.state)).length;
    const problemsFor = (name: string) => problems.filter((p) => p.project === name).length;

    return (
        <div className='flex h-dvh'>
            {/* Sidebar (desktop) */}
            <aside className='hidden w-[248px] shrink-0 flex-col border-r border-line bg-rail md:flex'>
                <a href='/overview' className='flex items-center gap-2.5 px-5 pt-5 pb-6'>
                    <Mark />
                    <span className='text-[15px] font-semibold tracking-[-0.01em] text-ink'>Alákòóso</span>
                </a>
                <nav className='space-y-0.5 px-3' aria-label='Main'>
                    {NAV.map((entry) => {
                        const active = isActive(path, entry.to);
                        const Icon = entry.icon;
                        return (
                            <Link
                                key={entry.to}
                                to={entry.to}
                                aria-current={active ? 'page' : undefined}
                                className={cx(
                                    'flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-sm',
                                    active
                                        ? 'bg-surface font-medium text-ink shadow-[0_1px_2px_oklch(0.2_0.02_260/0.08)]'
                                        : 'text-ink-2 hover:bg-sunken hover:text-ink'
                                )}
                            >
                                <Icon className='size-[18px]' />
                                {entry.label}
                                {entry.badge && problems.length > 0 && (
                                    <span className='tnum ml-auto rounded-md bg-wait-soft px-1.5 text-xs font-medium text-warn-ink'>
                                        {problems.length}
                                    </span>
                                )}
                            </Link>
                        );
                    })}
                </nav>

                <div className='mt-7 flex items-center px-5 pb-1.5'>
                    <span className='text-xs font-medium text-ink-3'>Projects</span>
                </div>
                <div className='min-h-0 flex-1 space-y-0.5 overflow-y-auto px-3'>
                    {(projects.data ?? []).map((project) => {
                        const to = `/projects/${encodeURIComponent(project.name)}`;
                        const active = path === to || path.startsWith(`${to}/`);
                        const count = problemsFor(project.name);
                        const busy = running.has(project.name);
                        return (
                            <Link
                                key={project.name}
                                to='/projects/$name'
                                params={{ name: project.name }}
                                aria-current={active ? 'page' : undefined}
                                className={cx(
                                    'flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-sm',
                                    active
                                        ? 'bg-surface font-medium text-ink shadow-[0_1px_2px_oklch(0.2_0.02_260/0.08)]'
                                        : 'text-ink-2 hover:bg-sunken hover:text-ink'
                                )}
                            >
                                <span
                                    className={cx(
                                        'size-2 shrink-0 rounded-full',
                                        busy
                                            ? 'bg-live [animation:sector-pulse_1.8s_ease-in-out_infinite]'
                                            : project.exists
                                              ? 'bg-line-strong'
                                              : 'border border-dashed border-ink-3'
                                    )}
                                    title={busy ? 'An agent is working' : project.exists ? 'Idle' : 'Folder is missing'}
                                />
                                <span className='truncate'>{project.name}</span>
                                {count > 0 && (
                                    <span className='tnum ml-auto rounded-md bg-wait-soft px-1.5 text-xs font-medium text-warn-ink'>
                                        {count}
                                    </span>
                                )}
                            </Link>
                        );
                    })}
                    {projects.data?.length === 0 && (
                        <p className='px-2.5 text-[13px] leading-5 text-ink-3'>
                            None yet. Run <code className='font-mono text-xs'>alakoso init</code> in a repo.
                        </p>
                    )}
                </div>

                <div className='space-y-3 border-t border-line px-5 py-4'>
                    <div className='flex items-center justify-between text-[13px] text-ink-2'>
                        <span>{runningCount ? `${runningCount} running` : 'Nothing running'}</span>
                        <LiveDot live={live} />
                    </div>
                    <ThemeSwitch />
                </div>
            </aside>

            <div className='flex min-w-0 flex-1 flex-col'>
                {/* Phone top bar */}
                <header className='flex h-12 shrink-0 items-center gap-2.5 border-b border-line bg-rail px-4 pt-[env(safe-area-inset-top)] md:hidden'>
                    <Mark />
                    <span className='text-[15px] font-semibold text-ink'>Alákòóso</span>
                    <span className='ml-auto'>
                        <LiveDot live={live} />
                    </span>
                    <ThemeSwitch />
                </header>

                <main className='min-h-0 flex-1 overflow-y-auto pb-[calc(64px+env(safe-area-inset-bottom))] md:pb-0'>
                    <Outlet />
                </main>
            </div>

            {/* Phone tab bar */}
            <nav
                className='fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-rail pb-[env(safe-area-inset-bottom)] md:hidden'
                aria-label='Main'
            >
                {NAV.map((entry) => {
                    const active = isActive(path, entry.to);
                    const Icon = entry.icon;
                    return (
                        <Link
                            key={entry.to}
                            to={entry.to}
                            aria-current={active ? 'page' : undefined}
                            className={cx(
                                'relative flex h-[60px] flex-col items-center justify-center gap-0.5 text-[11px] font-medium',
                                active ? 'text-accent' : 'text-ink-3'
                            )}
                        >
                            <Icon className='size-5' />
                            {entry.label}
                            {entry.badge && problems.length > 0 && (
                                <span className='tnum absolute top-1.5 left-[calc(50%+6px)] min-w-[18px] rounded-full bg-wait px-1 text-center text-[11px] leading-[18px] font-semibold text-[oklch(0.25_0.05_80)]'>
                                    {problems.length}
                                </span>
                            )}
                        </Link>
                    );
                })}
            </nav>
            <Toaster />
        </div>
    );
}
