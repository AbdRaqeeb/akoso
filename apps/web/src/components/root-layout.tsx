/** Root route: first-run setup and sign-in guards around the main dashboard shell. */

import { Outlet, useNavigate, useRouterState } from '@tanstack/react-router';
import { useEffect } from 'react';
import { ApiError } from '@/lib/api';
import { useMe, useSetupStatus } from '@/lib/hooks';
import { safeNext } from '@/lib/permissions';
import { Toaster } from '@/lib/toast';
import { LoadingScreen } from '@/routes/auth';
import { Shell } from './shell';

const isInviteOrReset = (path: string) => path.startsWith('/invite/') || path.startsWith('/reset/');
const isPublicPage = (path: string) =>
    path === '/login' || path === '/setup' || path.startsWith('/invite/') || path.startsWith('/reset/');

function ErrorScreen({ message, onRetry }: { message: string; onRetry: () => void }) {
    return (
        <div className='grid min-h-dvh place-items-center bg-bg px-4'>
            <div className='max-w-sm text-center'>
                <p className='text-sm text-bad [overflow-wrap:anywhere]'>{message}</p>
                <button
                    type='button'
                    onClick={onRetry}
                    className='mt-4 inline-flex h-10 items-center rounded-[10px] bg-accent px-4 text-sm font-medium text-accent-ink'
                >
                    Try again
                </button>
            </div>
        </div>
    );
}

export function RootLayout() {
    const location = useRouterState({ select: (state) => state.location });
    const path = location.pathname;
    const searchStr = location.searchStr;
    const navigate = useNavigate();
    const setup = useSetupStatus();
    const needsSetup = setup.data?.needsSetup;
    const hasUsers = setup.data?.hasUsers ?? false;
    const me = useMe(hasUsers);

    useEffect(() => {
        if (!setup.data) return;
        if (needsSetup) {
            if (path !== '/setup' && !isInviteOrReset(path)) {
                const next = path === '/' ? undefined : `${path}${searchStr}`;
                void navigate({ to: '/setup', search: next ? { next } : {}, replace: true });
            }
            return;
        }
        if (path === '/setup') {
            void navigate({ to: '/', replace: true });
            return;
        }
        if (path === '/login' && me.data) {
            const next = safeNext((location.search as { next?: string }).next);
            if (next === '/') void navigate({ to: '/', replace: true });
            else window.location.replace(next);
            return;
        }
        if (!isPublicPage(path) && me.error instanceof ApiError && me.error.status === 401) {
            const next = path === '/' && !searchStr ? undefined : `${path}${searchStr}`;
            void navigate({ to: '/login', search: next ? { next } : {}, replace: true });
        }
    }, [setup.data, needsSetup, path, searchStr, me.data, me.error, location.search, navigate]);

    if (setup.isLoading) return <LoadingScreen />;
    if (setup.error) {
        return (
            <ErrorScreen
                message={`Could not reach Akoso: ${setup.error.message}`}
                onRetry={() => void setup.refetch()}
            />
        );
    }
    if (!setup.data) return <LoadingScreen />;

    if (needsSetup) {
        if (path === '/setup' || isInviteOrReset(path)) {
            return (
                <>
                    <Outlet />
                    <Toaster />
                </>
            );
        }
        return <LoadingScreen label='Setting up Akoso…' />;
    }

    if (path === '/setup') return <LoadingScreen />;

    if (path === '/login') {
        if (me.isLoading || me.data) return <LoadingScreen />;
        return (
            <>
                <Outlet />
                <Toaster />
            </>
        );
    }

    if (isInviteOrReset(path)) {
        return (
            <>
                <Outlet />
                <Toaster />
            </>
        );
    }

    if (me.isLoading) return <LoadingScreen />;
    if (me.error) {
        if (me.error instanceof ApiError && me.error.status === 401)
            return <LoadingScreen label='Redirecting to sign in…' />;
        return <ErrorScreen message={me.error.message} onRetry={() => void me.refetch()} />;
    }
    if (!me.data) return <LoadingScreen label='Redirecting to sign in…' />;

    return (
        <>
            <Shell />
            <Toaster />
        </>
    );
}
