import { Outlet } from '@tanstack/react-router';
import { Monitor, Moon, Sun } from 'lucide-react';
import { useState } from 'react';
import { useLiveUpdates } from '@/lib/hooks';
import { Toaster } from '@/lib/toast';
import { cx, IconButton } from './ui';

type Theme = 'system' | 'light' | 'dark';
const THEMES: Theme[] = ['system', 'light', 'dark'];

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
            <main className='min-h-0 flex-1'>
                <Outlet />
            </main>
            <Toaster />
        </div>
    );
}
