import { Link, Outlet, useRouterState } from '@tanstack/react-router';
import { Activity, Inbox, KanbanSquare, LayoutDashboard, Monitor, Moon, Settings, Sun } from 'lucide-react';
import { useState } from 'react';
import { useLiveUpdates } from '@/lib/hooks';
import { Toaster } from '@/lib/toast';
import { cx, IconButton } from './ui';

type Theme = 'system' | 'light' | 'dark';
const THEMES: Theme[] = ['system', 'light', 'dark'];

const TABS = [
    { to: '/', label: 'Board', icon: KanbanSquare },
    { to: '/overview', label: 'Overview', icon: LayoutDashboard },
    { to: '/inbox', label: 'Inbox', icon: Inbox },
    { to: '/activity', label: 'Activity', icon: Activity },
    { to: '/settings', label: 'Settings', icon: Settings },
];

function useTheme(): [Theme, () => void] {
    const [theme, setTheme] = useState<Theme>(
        () => (document.documentElement.dataset.theme as Theme | undefined) ?? 'system'
    );
    const cycle = () => {
        const next = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length] as Theme;
        if (next === 'system') delete document.documentElement.dataset.theme;
        else document.documentElement.dataset.theme = next;
        try {
            if (next === 'system') localStorage.removeItem('alakoso-theme');
            else localStorage.setItem('alakoso-theme', next);
        } catch {
            /* private mode */
        }
        setTheme(next);
    };
    return [theme, cycle];
}

export function Shell() {
    const live = useLiveUpdates();
    const [theme, cycleTheme] = useTheme();
    const ThemeIcon = theme === 'light' ? Sun : theme === 'dark' ? Moon : Monitor;
    const router = useRouterState();
    const path = router.location.pathname;
    return (
        <div className='flex h-dvh flex-col'>
            <header className='flex h-12 shrink-0 items-center gap-3 border-b border-line bg-rail px-4 pt-[env(safe-area-inset-top)] md:px-6'>
                <a href='/' className='text-[15px] font-semibold tracking-[-0.01em] text-ink'>
                    Alákòóso
                </a>
                <span
                    className={cx(
                        'ml-auto inline-flex items-center gap-1.5 text-xs',
                        live === 'live' ? 'text-ink-3' : 'text-warn-ink'
                    )}
                    title={
                        live === 'live'
                            ? 'Updates arrive as they happen'
                            : 'Lost the live connection; checking every few seconds'
                    }
                >
                    <span className={cx('size-1.5 rounded-full', live === 'live' ? 'bg-done' : 'bg-wait')} />
                    {live === 'live' ? 'Live' : 'Reconnecting'}
                </span>
                <IconButton label={`Theme: ${theme}`} onClick={cycleTheme}>
                    <ThemeIcon className='size-[18px]' />
                </IconButton>
            </header>
            <main className='min-h-0 flex-1 overflow-y-auto pb-[84px] md:pb-0'>
                <Outlet />
            </main>
            <nav className='fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-rail pb-[env(safe-area-inset-bottom)] md:hidden'>
                {TABS.map((tab) => {
                    const active = tab.to === '/' ? path === '/' : path.startsWith(tab.to);
                    const Icon = tab.icon;
                    return (
                        <Link
                            key={tab.to}
                            to={tab.to}
                            aria-current={active ? 'page' : undefined}
                            className={cx(
                                'flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px] font-medium',
                                active ? 'text-accent' : 'text-ink-3'
                            )}
                        >
                            <Icon className='size-5' />
                            {tab.label}
                        </Link>
                    );
                })}
            </nav>
            <Toaster />
        </div>
    );
}
