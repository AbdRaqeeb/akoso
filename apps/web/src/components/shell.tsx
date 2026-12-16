import { useQueryClient } from '@tanstack/react-query';
import { Link, Outlet, useNavigate, useRouterState } from '@tanstack/react-router';
import {
    Activity,
    BookOpen,
    CheckCheck,
    Coins,
    FolderGit2,
    Inbox,
    KanbanSquare,
    Layers,
    LayoutDashboard,
    LogOut,
    type LucideIcon,
    Monitor,
    Moon,
    Repeat,
    Sun,
    Target,
    UserRound,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { ApprovalCountBadge } from '@/components/approvals';
import { api } from '@/lib/api';
import { RUN_ACTIVE } from '@/lib/format';
import { useApprovals, useLiveUpdates, useMe, useProblems, useProjects, useRuns } from '@/lib/hooks';
import { toast } from '@/lib/toast';
import { Button, cx, Dialog, IconButton } from './ui';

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
    { to: '/goals', label: 'Goals', icon: Target },
    { to: '/routines', label: 'Routines', icon: Repeat },
    { to: '/skills', label: 'Skills', icon: BookOpen },
    { to: '/inbox', label: 'Needs you', icon: Inbox, badge: true },
    { to: '/activity', label: 'Activity', icon: Activity },
    { to: '/costs', label: 'Costs', icon: Coins },
    { to: '/projects', label: 'Projects', icon: FolderGit2 },
    { to: '/portfolios', label: 'Portfolios', icon: Layers },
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
            if (next === 'system') localStorage.removeItem('akoso-theme');
            else localStorage.setItem('akoso-theme', next);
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

function initials(name: string): string {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    return (parts.length > 1 ? `${parts[0]?.[0] ?? ''}${parts[1]?.[0] ?? ''}` : (parts[0]?.[0] ?? '?')).toUpperCase();
}

export function Shell() {
    const live = useLiveUpdates();
    const path = useRouterState().location.pathname;
    const projects = useProjects();
    const problemsQuery = useProblems();
    const approvalsQuery = useApprovals('pending');
    const runs = useRuns();
    const me = useMe();
    const navigate = useNavigate();
    const client = useQueryClient();
    const [accountOpen, setAccountOpen] = useState(false);
    const [signingOut, setSigningOut] = useState(false);

    const signOut = async () => {
        setSigningOut(true);
        try {
            await api.logout();
            client.clear();
            setAccountOpen(false);
            void navigate({ to: '/login', replace: true });
        } catch (error) {
            toast(error instanceof Error ? error.message : 'Could not sign out.', true);
            setSigningOut(false);
        }
    };

    const problems = useMemo(() => problemsQuery.data ?? [], [problemsQuery.data]);
    const approvalCount = approvalsQuery.data?.length ?? 0;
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
                    <span className='text-[15px] font-semibold tracking-[-0.01em] text-ink'>Akoso</span>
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
                                {entry.badge && (problems.length > 0 || approvalCount > 0) && (
                                    <span className='ml-auto inline-flex items-center gap-1'>
                                        {problems.length > 0 && (
                                            <span
                                                className='tnum rounded-md bg-wait-soft px-1.5 text-xs font-medium text-warn-ink'
                                                title={`${problems.length} problem${problems.length === 1 ? '' : 's'}`}
                                            >
                                                {problems.length}
                                            </span>
                                        )}
                                        <ApprovalCountBadge count={approvalCount} />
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
                            None yet. Run <code className='font-mono text-xs'>akoso init</code> in a repo.
                        </p>
                    )}
                </div>

                <div className='space-y-3 border-t border-line px-5 py-4'>
                    <div className='flex items-center justify-between text-[13px] text-ink-2'>
                        <span>{runningCount ? `${runningCount} running` : 'Nothing running'}</span>
                        <LiveDot live={live} />
                    </div>
                    <ThemeSwitch />
                    <div className='border-t border-line pt-3'>
                        <div className='flex items-center gap-2'>
                            <span
                                aria-hidden
                                className='flex size-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-xs font-semibold text-accent'
                            >
                                {initials(me.data?.name || me.data?.email || '')}
                            </span>
                            <div className='min-w-0 flex-1'>
                                <p className='truncate text-[13px] font-medium text-ink'>
                                    {me.data?.name || 'Account'}
                                </p>
                                <p className='truncate text-xs text-ink-3'>{me.data?.email}</p>
                            </div>
                        </div>
                        <Button
                            size='sm'
                            variant='ghost'
                            icon={<LogOut className='size-3.5' />}
                            busy={signingOut}
                            onClick={() => void signOut()}
                            className='mt-2 w-full justify-start px-2'
                        >
                            Sign out
                        </Button>
                    </div>
                </div>
            </aside>

            <div className='flex min-w-0 flex-1 flex-col'>
                {/* Phone top bar */}
                <header className='flex h-12 shrink-0 items-center gap-2.5 border-b border-line bg-rail px-4 pt-[env(safe-area-inset-top)] md:hidden'>
                    <Mark />
                    <span className='text-[15px] font-semibold text-ink'>Akoso</span>
                    {approvalCount > 0 && (
                        <a
                            href='/inbox'
                            className='ml-auto inline-flex items-center gap-1 rounded-md bg-wait-soft px-2 py-1 text-xs font-medium text-warn-ink'
                            aria-label={`${approvalCount} pending approvals`}
                        >
                            <CheckCheck className='size-3.5' />
                            <span className='tnum'>{approvalCount}</span>
                        </a>
                    )}
                    <span className={approvalCount > 0 ? '' : 'ml-auto'}>
                        <LiveDot live={live} />
                    </span>
                    <ThemeSwitch />
                    <IconButton label='Account' className='size-8' onClick={() => setAccountOpen(true)}>
                        <UserRound className='size-4' />
                    </IconButton>
                </header>

                <main className='min-h-0 flex-1 overflow-y-auto pb-[calc(64px+env(safe-area-inset-bottom))] md:pb-0'>
                    <Outlet />
                </main>
            </div>

            {/* Phone tab bar */}
            <nav
                className='fixed inset-x-0 bottom-0 z-30 grid grid-cols-10 border-t border-line bg-rail pb-[env(safe-area-inset-bottom)] md:hidden'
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
                                'relative flex h-[60px] min-w-0 flex-col items-center justify-center gap-0.5 px-0.5 text-[8px] font-medium sm:text-[10px]',
                                active ? 'text-accent' : 'text-ink-3'
                            )}
                        >
                            <Icon className='size-5' />
                            <span className='max-w-full truncate'>{entry.label}</span>
                            {entry.badge && problems.length + approvalCount > 0 && (
                                <span
                                    className='tnum absolute top-1.5 left-[calc(50%+6px)] min-w-[18px] rounded-full bg-wait px-1 text-center text-[11px] leading-[18px] font-semibold text-[oklch(0.25_0.05_80)]'
                                    title={`${problems.length} problem${problems.length === 1 ? '' : 's'}, ${approvalCount} pending approval${approvalCount === 1 ? '' : 's'}`}
                                >
                                    {problems.length + approvalCount}
                                </span>
                            )}
                        </Link>
                    );
                })}
            </nav>
            <Dialog
                open={accountOpen}
                onOpenChange={setAccountOpen}
                title='Account'
                footer={
                    <Button
                        variant='danger'
                        icon={<LogOut className='size-3.5' />}
                        busy={signingOut}
                        onClick={() => void signOut()}
                    >
                        Sign out
                    </Button>
                }
            >
                <div className='flex items-center gap-3'>
                    <span
                        aria-hidden
                        className='flex size-10 shrink-0 items-center justify-center rounded-full bg-accent-soft text-sm font-semibold text-accent'
                    >
                        {initials(me.data?.name || me.data?.email || '')}
                    </span>
                    <div className='min-w-0'>
                        <p className='truncate text-sm font-medium text-ink'>{me.data?.name || 'Account'}</p>
                        <p className='truncate text-[13px] text-ink-3'>{me.data?.email}</p>
                    </div>
                </div>
            </Dialog>
        </div>
    );
}
