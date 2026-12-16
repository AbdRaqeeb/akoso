import { useQueryClient } from '@tanstack/react-query';
import { Link, Outlet, useNavigate, useRouterState } from '@tanstack/react-router';
import {
    Activity,
    BookOpen,
    CheckCheck,
    Coins,
    FolderGit2,
    HelpCircle,
    Inbox,
    KanbanSquare,
    Layers,
    LayoutDashboard,
    LayoutTemplate,
    LogOut,
    type LucideIcon,
    Monitor,
    Moon,
    MoreHorizontal,
    Network,
    Repeat,
    Search,
    Sun,
    Target,
    UserRound,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { ApprovalCountBadge } from '@/components/approvals';
import { paletteShortcutLabel, SearchPalette } from '@/components/search-palette';
import { api } from '@/lib/api';
import { RUN_ACTIVE } from '@/lib/format';
import { useApprovals, useLiveUpdates, useMe, useProblems, useProjects, useRuns } from '@/lib/hooks';
import { toast } from '@/lib/toast';
import { helpUrl } from '../lib/help';
import { Mark } from './logo';
import { Button, cx, Dialog, IconButton } from './ui';

type Theme = 'system' | 'light' | 'dark';

interface NavEntry {
    to: string;
    label: string;
    icon: LucideIcon;
    /** Show a count badge: problems + approvals, or approvals only. */
    badge?: 'needs' | 'approvals';
}

const NAV: NavEntry[] = [
    { to: '/overview', label: 'Overview', icon: LayoutDashboard },
    { to: '/', label: 'Board', icon: KanbanSquare },
    { to: '/goals', label: 'Goals', icon: Target },
    { to: '/routines', label: 'Routines', icon: Repeat },
    { to: '/org', label: 'Organization', icon: Network },
    { to: '/portfolios', label: 'Portfolios', icon: Layers },
    { to: '/inbox', label: 'Needs you', icon: Inbox, badge: 'needs' },
    { to: '/approvals', label: 'Approvals', icon: CheckCheck, badge: 'approvals' },
    { to: '/costs', label: 'Costs', icon: Coins },
    { to: '/activity', label: 'Activity', icon: Activity },
    { to: '/skills', label: 'Skills', icon: BookOpen },
    { to: '/templates', label: 'Templates', icon: LayoutTemplate },
    { to: '/projects', label: 'Projects', icon: FolderGit2 },
];

const PRIMARY_MOBILE = ['/overview', '/', '/inbox', '/projects'];
const PRIMARY_MOBILE_ENTRIES = PRIMARY_MOBILE.map((to) => NAV.find((entry) => entry.to === to) as NavEntry);

function isActive(path: string, to: string): boolean {
    return to === '/' ? path === '/' : path === to || path.startsWith(`${to}/`);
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

function LiveDot({ live, compact = false }: { live: 'live' | 'polling'; compact?: boolean }) {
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
            <span className={cx(compact && 'sr-only')}>{live === 'live' ? 'Live' : 'Reconnecting'}</span>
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
    const location = useRouterState().location;
    const path = location.pathname;
    const help = helpUrl(path, (location.search as { tab?: string }).tab);
    const projects = useProjects();
    const problemsQuery = useProblems();
    const approvalsQuery = useApprovals('pending');
    const runs = useRuns();
    const me = useMe();
    const navigate = useNavigate();
    const client = useQueryClient();
    const [accountOpen, setAccountOpen] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const [paletteOpen, setPaletteOpen] = useState(false);
    const [signingOut, setSigningOut] = useState(false);
    const shortcut = paletteShortcutLabel();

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
    const badgeFor = (entry: NavEntry) => {
        if (entry.badge === 'needs') return { problems: problems.length, approvals: approvalCount };
        if (entry.badge === 'approvals') return { problems: 0, approvals: approvalCount };
        return { problems: 0, approvals: 0 };
    };

    return (
        <div className='flex h-dvh'>
            {/* Sidebar (desktop) */}
            <aside className='hidden w-[248px] shrink-0 flex-col overflow-y-auto border-r border-line bg-rail md:flex'>
                <a href='/overview' className='flex items-center gap-2.5 px-5 pt-5 pb-4'>
                    <Mark />
                    <span className='text-[15px] font-semibold tracking-[-0.01em] text-ink'>Akoso</span>
                </a>
                <div className='px-3 pb-3'>
                    <button
                        type='button'
                        onClick={() => setPaletteOpen(true)}
                        className='flex h-9 w-full items-center gap-2.5 rounded-lg border border-line bg-surface px-2.5 text-sm text-ink-3 hover:border-line-strong hover:text-ink'
                        aria-label='Search issues, runs, comments and agents'
                    >
                        <Search className='size-4 shrink-0' />
                        <span className='min-w-0 flex-1 truncate text-left'>Search</span>
                        <kbd className='rounded-md border border-line bg-sunken px-1.5 py-0.5 font-mono text-[11px] text-ink-3'>
                            {shortcut}
                        </kbd>
                    </button>
                </div>
                <nav className='shrink-0 space-y-0.5 px-3 pb-1' aria-label='Main'>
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
                                {(() => {
                                    const counts = badgeFor(entry);
                                    if (counts.problems === 0 && counts.approvals === 0) return null;
                                    return (
                                        <span className='ml-auto inline-flex items-center gap-1'>
                                            {counts.problems > 0 && (
                                                <span
                                                    className='tnum rounded-md bg-wait-soft px-1.5 text-xs font-medium text-warn-ink'
                                                    title={`${counts.problems} problem${counts.problems === 1 ? '' : 's'}`}
                                                >
                                                    {counts.problems}
                                                </span>
                                            )}
                                            <ApprovalCountBadge count={counts.approvals} />
                                        </span>
                                    );
                                })()}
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
                    <div className='flex items-center justify-between gap-2'>
                        <ThemeSwitch />
                        <a
                            href={help}
                            target='_blank'
                            rel='noreferrer'
                            className='inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[13px] text-ink-2 hover:bg-hover hover:text-ink'
                        >
                            <HelpCircle className='size-4' />
                            Help
                        </a>
                    </div>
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
                    <span className={approvalCount > 0 ? 'ml-auto' : 'ml-auto'}>
                        <LiveDot live={live} compact />
                    </span>
                    <a
                        href={help}
                        target='_blank'
                        rel='noreferrer'
                        aria-label='Help for this page'
                        className='inline-flex size-8 items-center justify-center rounded-md text-ink-2 hover:bg-hover'
                    >
                        <HelpCircle className='size-4' />
                    </a>
                    <IconButton label='Search' className='size-8' onClick={() => setPaletteOpen(true)}>
                        <Search className='size-4' />
                    </IconButton>
                    <IconButton label='Account' className='size-8' onClick={() => setAccountOpen(true)}>
                        <UserRound className='size-4' />
                    </IconButton>
                </header>

                <main className='min-h-0 flex-1 overflow-y-auto pb-[calc(64px+env(safe-area-inset-bottom))] md:pb-0'>
                    <Outlet />
                </main>
            </div>

            {/* Phone tab bar: primary tabs plus a menu sheet for every page. */}
            <nav
                className='fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-rail pb-[env(safe-area-inset-bottom)] md:hidden'
                aria-label='Main'
            >
                {PRIMARY_MOBILE_ENTRIES.map((entry) => {
                    const active = isActive(path, entry.to);
                    const Icon = entry.icon;
                    const counts = badgeFor(entry);
                    const totalBadge = counts.problems + counts.approvals;
                    return (
                        <Link
                            key={entry.to}
                            to={entry.to}
                            aria-current={active ? 'page' : undefined}
                            className={cx(
                                'relative flex h-[60px] min-w-0 flex-col items-center justify-center gap-0.5 px-0.5 text-[10px] font-medium',
                                active ? 'text-accent' : 'text-ink-3'
                            )}
                        >
                            <Icon className='size-5' />
                            <span className='max-w-full truncate'>{entry.label}</span>
                            {totalBadge > 0 && (
                                <span
                                    className='tnum absolute top-1.5 left-[calc(50%+6px)] min-w-[18px] rounded-full bg-wait px-1 text-center text-[11px] leading-[18px] font-semibold text-[oklch(0.25_0.05_80)]'
                                    title={`${counts.problems} problem${counts.problems === 1 ? '' : 's'}, ${counts.approvals} pending approval${counts.approvals === 1 ? '' : 's'}`}
                                >
                                    {totalBadge}
                                </span>
                            )}
                        </Link>
                    );
                })}
                <button
                    type='button'
                    onClick={() => setMenuOpen(true)}
                    aria-label='More pages'
                    aria-current={!PRIMARY_MOBILE.includes(path) ? 'page' : undefined}
                    className={cx(
                        'relative flex h-[60px] min-w-0 flex-col items-center justify-center gap-0.5 px-0.5 text-[10px] font-medium',
                        !PRIMARY_MOBILE.includes(path) ? 'text-accent' : 'text-ink-3'
                    )}
                >
                    <MoreHorizontal className='size-5' />
                    <span className='max-w-full truncate'>More</span>
                    {problems.length + approvalCount > 0 && (
                        <span className='tnum absolute top-1.5 left-[calc(50%+6px)] min-w-[18px] rounded-full bg-wait px-1 text-center text-[11px] leading-[18px] font-semibold text-[oklch(0.25_0.05_80)]'>
                            {problems.length + approvalCount}
                        </span>
                    )}
                </button>
            </nav>
            <Dialog open={menuOpen} onOpenChange={setMenuOpen} title='All pages'>
                <nav className='grid grid-cols-2 gap-2' aria-label='All pages'>
                    {NAV.map((entry) => {
                        const active = isActive(path, entry.to);
                        const Icon = entry.icon;
                        const counts = badgeFor(entry);
                        const totalBadge = counts.problems + counts.approvals;
                        return (
                            <Link
                                key={entry.to}
                                to={entry.to}
                                onClick={() => setMenuOpen(false)}
                                aria-current={active ? 'page' : undefined}
                                className={cx(
                                    'flex h-11 min-w-0 items-center gap-2.5 rounded-xl border px-3 text-sm',
                                    active
                                        ? 'border-accent/40 bg-accent-soft font-medium text-ink'
                                        : 'border-line bg-surface text-ink-2 hover:bg-sunken hover:text-ink'
                                )}
                            >
                                <Icon className='size-4 shrink-0' />
                                <span className='min-w-0 flex-1 truncate'>{entry.label}</span>
                                {totalBadge > 0 && (
                                    <span className='tnum rounded-full bg-wait px-1.5 text-xs font-semibold text-[oklch(0.25_0.05_80)]'>
                                        {totalBadge}
                                    </span>
                                )}
                            </Link>
                        );
                    })}
                </nav>
            </Dialog>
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
                <div className='mt-4 flex items-center justify-between gap-3 border-t border-line pt-4'>
                    <span className='text-sm text-ink-2'>Theme</span>
                    <ThemeSwitch />
                </div>
            </Dialog>
            <SearchPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
        </div>
    );
}
