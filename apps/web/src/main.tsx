import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
    createRootRoute,
    createRoute,
    createRouter,
    type ErrorComponentProps,
    RouterProvider,
} from '@tanstack/react-router';
import { type ReactElement, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RootLayout } from './components/root-layout';
import { ActivityPage } from './routes/activity';
import { ApprovalsPage } from './routes/approvals';
import { InvitePage, LoginPage, ResetPage, SetupPage } from './routes/auth';
import { BoardPage, type BoardSearch } from './routes/board';
import { ConflictsPage } from './routes/conflicts';
import { CostsPage } from './routes/costs';
import { GitPage } from './routes/git';
import { GoalsPage } from './routes/goals';
import { InboxPage } from './routes/inbox';
import { OrgPage } from './routes/org';
import { OverviewPage } from './routes/overview';
import {
    PORTFOLIO_TABS,
    PortfolioPage,
    type PortfolioSearch,
    PortfoliosPage,
    type PortfolioTab,
} from './routes/portfolios';
import { SettingsPage } from './routes/settings';
import './styles.css';
import { PROJECT_TABS, ProjectPage, type ProjectSearch, type ProjectTab } from './routes/project';
import { ProjectsPage } from './routes/projects';
import { RoutinesPage } from './routes/routines';
import { SkillsPage } from './routes/skills';
import { TemplatesPage } from './routes/templates';

const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

const rootRoute = createRootRoute({ component: RootLayout });

const boardRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: BoardPage,
    // Deep links: /?project=x&issue=y opens that issue.
    validateSearch: (s: Record<string, unknown>): BoardSearch => ({
        project: text(s.project),
        issue: text(s.issue),
        ip: text(s.ip),
    }),
});

const loginRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/login',
    component: LoginPage,
    validateSearch: (s: Record<string, unknown>): { next?: string; error?: string } => ({
        next: text(s.next),
        error: text(s.error),
    }),
});

const setupRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/setup',
    component: SetupPage,
    validateSearch: (s: Record<string, unknown>): { next?: string } => ({ next: text(s.next) }),
});

const inviteRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/invite/$token',
    component: InvitePage,
});

const resetRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/reset/$token',
    component: ResetPage,
});

function PageError({ error, reset }: ErrorComponentProps) {
    return (
        <div className='mx-auto max-w-xl px-4 pt-16 text-center md:pt-24'>
            <h1 className='text-xl font-semibold text-ink'>This page hit an error</h1>
            <pre className='mt-5 overflow-auto rounded-xl border border-line bg-sunken p-3 text-left font-mono text-xs whitespace-pre-wrap text-bad'>
                {String((error as Error)?.message ?? error)}
            </pre>
            <button
                type='button'
                onClick={reset}
                className='mt-5 inline-flex h-10 items-center rounded-[10px] bg-accent px-4 text-sm font-medium text-accent-ink'
            >
                Try again
            </button>
        </div>
    );
}

const page = (path: string, component: () => ReactElement) =>
    createRoute({ getParentRoute: () => rootRoute, path, component });

const projectRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/projects/$name',
    component: ProjectPage,
    validateSearch: (s: Record<string, unknown>): ProjectSearch => ({
        tab: PROJECT_TABS.includes(s.tab as ProjectTab) ? (s.tab as ProjectTab) : undefined,
    }),
});

const portfoliosRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/portfolios',
    component: PortfoliosPage,
});

const portfolioRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/portfolios/$id',
    component: PortfolioPage,
    validateSearch: (s: Record<string, unknown>): PortfolioSearch => ({
        tab: PORTFOLIO_TABS.includes(s.tab as PortfolioTab) ? (s.tab as PortfolioTab) : undefined,
    }),
});

const router = createRouter({
    routeTree: rootRoute.addChildren([
        boardRoute,
        loginRoute,
        setupRoute,
        inviteRoute,
        resetRoute,
        page('/overview', OverviewPage),
        page('/inbox', InboxPage),
        page('/activity', ActivityPage),
        page('/costs', CostsPage),
        page('/goals', GoalsPage),
        page('/org', OrgPage),
        page('/approvals', ApprovalsPage),
        page('/routines', RoutinesPage),
        page('/skills', SkillsPage),
        page('/templates', TemplatesPage),
        page('/git', () => <GitPage />),
        page('/settings', SettingsPage),
        page('/settings/$section', SettingsPage),
        page('/settings/projects/$name', SettingsPage),
        page('/settings/projects/$name/$section', SettingsPage),
        page('/projects', ProjectsPage),
        portfoliosRoute,
        portfolioRoute,
        page('/projects/$name/issues/$key/conflicts', ConflictsPage),
        projectRoute,
    ]),
    defaultErrorComponent: PageError,
});

declare module '@tanstack/react-router' {
    interface Register {
        router: typeof router;
    }
}

const queryClient = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: true, retry: 1 } } });

createRoot(document.getElementById('root') as HTMLElement).render(
    <StrictMode>
        <QueryClientProvider client={queryClient}>
            <RouterProvider router={router} />
        </QueryClientProvider>
    </StrictMode>
);
