import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from './api';
import { canProject, isInstanceAdmin, type ProjectAction, roleFor } from './permissions';
import { summarizeTemplateImport } from './templates';
import { toast } from './toast';
import type {
    Approval,
    ApprovalStatus,
    BudgetScope,
    BudgetStatus,
    CostGroupBy,
    CostTotals,
    Issue,
    IssueStatus,
    NewGoalInput,
    NewIssueInput,
    NewPortfolioInput,
    NewRoutineInput,
    OrgChart,
    PortfolioBoard,
    PortfolioDetail,
    PortfolioPatchInput,
    PortfolioSummary,
    PreviewAction,
    ProblemAction,
    ProjectMember,
    ProjectRole,
    ProjectTemplate,
    RoutinePatchInput,
    RunAction,
    SearchKind,
    SearchResults,
    SecretMetadata,
    TemplateLibrarySummary,
    User,
} from './types';

export const keys = {
    setup: ['setup'] as const,
    me: ['me'] as const,
    members: (project: string) => ['members', project] as const,
    agents: (project: string) => ['agents', project] as const,
    skills: (project?: string) => ['skills', project ?? ''] as const,
    users: ['users'] as const,
    invites: ['invites'] as const,
    apiKeys: ['api-keys'] as const,
    invite: (token: string) => ['invite', token] as const,
    reset: (token: string) => ['reset', token] as const,
    projects: ['projects'] as const,
    portfolios: ['portfolios'] as const,
    portfolio: (id: string) => ['portfolio', id] as const,
    portfolioBoard: (id: string, query?: string) => ['portfolio-board', id, query ?? ''] as const,
    budgets: ['budgets'] as const,
    approvals: (status: ApprovalStatus | 'all') => ['approvals', status] as const,
    goals: ['goals'] as const,
    goal: (id: number) => ['goal', id] as const,
    routines: ['routines'] as const,
    org: (query: { project?: string; portfolio?: string }) =>
        ['org', query.project ?? '', query.portfolio ?? ''] as const,
    search: (q: string, kinds?: SearchKind[]) => ['search', q, kinds?.join(',') ?? ''] as const,
    issues: ['issues'] as const,
    issue: (project: string, key: string) => ['issue', project, key] as const,
    runs: ['runs'] as const,
    latestRun: (project: string, key: string) => ['runs', project, key] as const,
    run: (id: number) => ['run', id] as const,
    runEvents: (id: number) => ['run-events', id] as const,
    runFile: (id: number, name: string) => ['run-file', id, name] as const,
    problems: (project?: string) => (project ? (['problems', project] as const) : (['problems'] as const)),
    problem: (id: string) => ['problem', id] as const,
    conflicts: (project: string, key: string) => ['conflicts', project, key] as const,
    conflictFile: (project: string, key: string, path: string) => ['conflict-file', project, key, path] as const,
    preview: (project: string) => ['preview', project] as const,
    chat: (project: string) => ['chat', project] as const,
    sessions: (project?: string) => (project ? (['sessions', project] as const) : (['sessions'] as const)),
    session: (id: string) => ['session', id] as const,
    costs: (query: { project?: string; by?: CostGroupBy; from?: string; to?: string }) =>
        ['costs', query.project ?? '', query.by ?? 'agent', query.from ?? '', query.to ?? ''] as const,
    issueCost: (project: string, key: string) => ['costs', 'issue', project, key] as const,
    configHistory: (project?: string) => ['config-history', project ?? ''] as const,
    secrets: (project: string) => ['secrets', project] as const,
    templates: ['templates'] as const,
    plugins: ['plugins'] as const,
};

export const usePlugins = () =>
    useQuery({
        queryKey: keys.plugins,
        queryFn: () => api.plugins(),
        retry: false,
        staleTime: 30_000,
    });

export const useSetupStatus = () =>
    useQuery({ queryKey: keys.setup, queryFn: api.setupStatus, retry: false, staleTime: 30_000 });

export const useMe = (enabled = true) => useQuery({ queryKey: keys.me, queryFn: api.me, enabled, retry: false });

export const useMembers = (project: string | undefined, enabled = true) =>
    useQuery({
        queryKey: keys.members(project ?? ''),
        queryFn: () => api.members(project as string),
        enabled: Boolean(project) && enabled,
        retry: false,
    });

export const useAgents = (project: string | undefined, enabled = true) =>
    useQuery({
        queryKey: keys.agents(project ?? ''),
        queryFn: () => api.agents(project as string),
        enabled: Boolean(project) && enabled,
        retry: false,
    });

export function useSetAgentPaused(project: string) {
    const client = useQueryClient();
    return useMutation({
        mutationFn: ({ name, paused }: { name: string; paused: boolean }) => api.setAgentPaused(project, name, paused),
        onSuccess: (agent) => {
            toast(agent.paused ? `Paused ${agent.name}` : `Resumed ${agent.name}`);
            void client.invalidateQueries({ queryKey: keys.agents(project) });
            void client.invalidateQueries({ queryKey: keys.issues });
            void client.invalidateQueries({ queryKey: keys.runs });
            void client.invalidateQueries({ queryKey: ['activity'] });
        },
        onError: (error) => toast(error.message, true),
    });
}

export function useReassignAgent(project: string) {
    const client = useQueryClient();
    return useMutation({
        mutationFn: ({ name, to }: { name: string; to: string }) => api.reassignAgent(project, name, to),
        onSuccess: (result) => {
            toast(
                `Reassigned ${result.count} open issue${result.count === 1 ? '' : 's'} from ${result.from} to ${result.to}`
            );
            void client.invalidateQueries({ queryKey: keys.agents(project) });
            void client.invalidateQueries({ queryKey: keys.issues });
            void client.invalidateQueries({ queryKey: keys.projects });
            void client.invalidateQueries({ queryKey: keys.runs });
            void client.invalidateQueries({ queryKey: ['activity'] });
        },
        onError: (error) => toast(error.message, true),
    });
}

export function useTerminateAgent(project: string) {
    const client = useQueryClient();
    return useMutation({
        mutationFn: (name: string) => api.terminateAgent(project, name),
        onSuccess: (result) => {
            toast(
                `Terminated ${result.agent.name}: stopped ${result.stoppedRuns} run${result.stoppedRuns === 1 ? '' : 's'}; paused`
            );
            void client.invalidateQueries({ queryKey: keys.agents(project) });
            void client.invalidateQueries({ queryKey: keys.issues });
            void client.invalidateQueries({ queryKey: keys.projects });
            void client.invalidateQueries({ queryKey: keys.runs });
            void client.invalidateQueries({ queryKey: ['problems'] });
            void client.invalidateQueries({ queryKey: ['activity'] });
        },
        onError: (error) => toast(error.message, true),
    });
}

export interface ProjectPermissions {
    user: User | undefined;
    members: ProjectMember[];
    role: ProjectRole | null;
    isAdmin: boolean;
    loading: boolean;
    error: Error | null;
    can: (action: ProjectAction) => boolean;
}

/** One project's role for the signed-in user, derived from the members list. */
export function useProjectPermissions(project: string | undefined): ProjectPermissions {
    const me = useMe();
    const members = useMembers(project);
    const admin = isInstanceAdmin(me.data);
    const role = roleFor(members.data, me.data?.id);
    return {
        user: me.data,
        members: members.data ?? [],
        role,
        isAdmin: admin,
        loading: me.isLoading || (Boolean(project) && members.isLoading),
        error: members.error ?? me.error,
        can: (action) => canProject(role, action, admin),
    };
}

/** Roles for many projects at once (the all-projects board). */
export function useProjectPermissionsMap(projects: string[]) {
    const me = useMe();
    const admin = isInstanceAdmin(me.data);
    const results = useQueries({
        queries: projects.map((project) => ({
            queryKey: keys.members(project),
            queryFn: () => api.members(project),
            enabled: Boolean(me.data) && projects.length > 0,
            retry: false,
        })),
    });
    const roles = new Map<string, ProjectRole | null>();
    projects.forEach((project, index) => {
        roles.set(project, roleFor(results[index]?.data as ProjectMember[] | undefined, me.data?.id));
    });
    return {
        admin,
        loading: me.isLoading || results.some((result) => result.isLoading),
        role: (project: string) => roles.get(project) ?? null,
        can: (project: string, action: ProjectAction) => canProject(roles.get(project), action, admin),
    };
}

export const useProjects = () => useQuery({ queryKey: keys.projects, queryFn: api.projects });

export const usePortfolios = () => useQuery({ queryKey: keys.portfolios, queryFn: api.portfolios });

export const usePortfolio = (id: string | undefined) =>
    useQuery({
        queryKey: keys.portfolio(id ?? ''),
        queryFn: () => api.portfolio(id as string),
        enabled: Boolean(id),
        retry: false,
    });

export const usePortfolioBoard = (id: string | undefined, query: { project?: string; status?: string } = {}) =>
    useQuery({
        queryKey: keys.portfolioBoard(id ?? '', JSON.stringify(query)),
        queryFn: () => api.portfolioBoard(id as string, query),
        enabled: Boolean(id),
        retry: false,
    });

function invalidatePortfolio(client: ReturnType<typeof useQueryClient>): void {
    void client.invalidateQueries({ queryKey: keys.portfolios });
    void client.invalidateQueries({ queryKey: ['portfolio'] });
    void client.invalidateQueries({ queryKey: ['portfolio-board'] });
    void client.invalidateQueries({ queryKey: keys.projects });
    void client.invalidateQueries({ queryKey: keys.issues });
    void client.invalidateQueries({ queryKey: keys.goals });
    void client.invalidateQueries({ queryKey: keys.budgets });
}

export function useCreatePortfolio() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: (input: NewPortfolioInput) => api.createPortfolio(input),
        onSuccess: (portfolio) => {
            toast(`Created portfolio: ${portfolio.name}`);
            invalidatePortfolio(client);
        },
        onError: (error) => toast(error.message, true),
    });
}

export function useUpdatePortfolio() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: ({ id, patch }: { id: string; patch: PortfolioPatchInput }) => api.updatePortfolio(id, patch),
        onSuccess: (_portfolio, { id }) => {
            toast('Portfolio updated');
            invalidatePortfolio(client);
            void client.invalidateQueries({ queryKey: keys.portfolio(id) });
        },
        onError: (error) => toast(error.message, true),
    });
}

export function useDeletePortfolio() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: (id: string) => api.deletePortfolio(id),
        onSuccess: () => {
            toast('Portfolio deleted');
            invalidatePortfolio(client);
        },
        onError: (error) => toast(error.message, true),
    });
}

export function useAssignPortfolioProject() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: ({ id, project }: { id: string; project: string }) => api.assignPortfolioProject(id, project),
        onSuccess: (detail) => {
            toast(
                `Assigned ${detail.projects.length} project${detail.projects.length === 1 ? '' : 's'} in ${detail.portfolio.name}`
            );
            invalidatePortfolio(client);
            void client.invalidateQueries({ queryKey: keys.portfolio(detail.portfolio.id) });
        },
        onError: (error) => toast(error.message, true),
    });
}

export function useUnassignPortfolioProject() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: ({ id, project }: { id: string; project: string }) => api.unassignPortfolioProject(id, project),
        onSuccess: (detail, { project }) => {
            toast(`Moved ${project} to the default portfolio`);
            invalidatePortfolio(client);
            void client.invalidateQueries({ queryKey: keys.portfolio(detail.portfolio.id) });
        },
        onError: (error) => toast(error.message, true),
    });
}

export function useSetPortfolioProjects() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: ({ id, projects }: { id: string; projects: string[] }) => api.setPortfolioProjects(id, projects),
        onSuccess: (detail) => {
            toast('Portfolio projects updated');
            invalidatePortfolio(client);
            void client.invalidateQueries({ queryKey: keys.portfolio(detail.portfolio.id) });
        },
        onError: (error) => toast(error.message, true),
    });
}

export const useOrg = (query: { project?: string; portfolio?: string } = {}) =>
    useQuery({
        queryKey: keys.org(query),
        queryFn: () => api.org(query),
        refetchInterval: 5000,
    });

export const useSearch = (q: string, enabled = true, kinds?: SearchKind[]) =>
    useQuery({
        queryKey: keys.search(q, kinds),
        queryFn: () => api.search(q, kinds ? { kinds } : {}),
        enabled: enabled && q.trim().length > 0,
        staleTime: 0,
    });

export const useGoals = () => useQuery({ queryKey: keys.goals, queryFn: api.goals });

export const useGoal = (id: number | undefined) =>
    useQuery({
        queryKey: keys.goal(id ?? 0),
        queryFn: () => api.goal(id as number),
        enabled: Boolean(id),
    });

export function useCreateGoal() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: (input: NewGoalInput) => api.createGoal(input),
        onSuccess: (goal) => {
            toast(`Created goal: ${goal.title}`);
            void client.invalidateQueries({ queryKey: keys.goals });
            void client.invalidateQueries({ queryKey: keys.projects });
        },
        onError: (error) => toast(error.message, true),
    });
}

export function useUpdateGoal() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: ({ id, patch }: { id: number; patch: Partial<NewGoalInput> }) => api.updateGoal(id, patch),
        onSuccess: (_goal, { id }) => {
            void client.invalidateQueries({ queryKey: keys.goals });
            void client.invalidateQueries({ queryKey: keys.goal(id) });
            toast('Goal updated');
        },
        onError: (error) => toast(error.message, true),
    });
}

export function useDeleteGoal() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: (id: number) => api.deleteGoal(id),
        onSuccess: () => {
            toast('Goal deleted');
            void client.invalidateQueries({ queryKey: keys.goals });
            void client.invalidateQueries({ queryKey: keys.issues });
        },
        onError: (error) => toast(error.message, true),
    });
}

export function usePlanGoal() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: ({ id, project }: { id: number; project?: string }) => api.planGoal(id, project ? { project } : {}),
        onSuccess: (_result, { id, project }) => {
            toast(`Lead is planning goal #${id}${project ? ` in ${project}` : ''}…`);
            void client.invalidateQueries({ queryKey: keys.goals });
            void client.invalidateQueries({ queryKey: keys.goal(id) });
            void client.invalidateQueries({ queryKey: keys.issues });
            void client.invalidateQueries({ queryKey: keys.projects });
        },
        onError: (error) => toast(error.message, true),
    });
}

export function useApprovePlan() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: (id: number) => api.approvePlan(id),
        onSuccess: (result, id) => {
            toast(
                `Approved plan: ${result.issues.length} issue${result.issues.length === 1 ? '' : 's'} moved to To do`
            );
            void client.invalidateQueries({ queryKey: keys.goals });
            void client.invalidateQueries({ queryKey: keys.goal(id) });
            void client.invalidateQueries({ queryKey: keys.issues });
            void client.invalidateQueries({ queryKey: keys.projects });
        },
        onError: (error) => toast(error.message, true),
    });
}

export const useRoutines = (project?: string) =>
    useQuery({
        queryKey: [...keys.routines, project ?? ''],
        queryFn: () => api.routines(project),
    });

export function useCreateRoutine() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: ({ project, input }: { project: string; input: NewRoutineInput }) =>
            api.createRoutine(project, input),
        onSuccess: (routine) => {
            toast(`Created routine: ${routine.name}`);
            void client.invalidateQueries({ queryKey: keys.routines });
        },
        onError: (error) => toast(error.message, true),
    });
}

export function useUpdateRoutine() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: ({ project, id, patch }: { project: string; id: number; patch: RoutinePatchInput }) =>
            api.updateRoutine(project, id, patch),
        onSuccess: (routine) => {
            toast(`Updated routine: ${routine.name}`);
            void client.invalidateQueries({ queryKey: keys.routines });
        },
        onError: (error) => toast(error.message, true),
    });
}

export function useDeleteRoutine() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: ({ project, id }: { project: string; id: number }) => api.deleteRoutine(project, id),
        onSuccess: () => {
            toast('Routine deleted');
            void client.invalidateQueries({ queryKey: keys.routines });
        },
        onError: (error) => toast(error.message, true),
    });
}

export function useTriggerRoutine() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: ({ project, id, payload }: { project: string; id: number; payload?: Record<string, unknown> }) =>
            api.triggerRoutine(project, id, payload),
        onSuccess: (result) => {
            toast(`Routine triggered: ${result.key}`);
            void client.invalidateQueries({ queryKey: keys.routines });
            void client.invalidateQueries({ queryKey: keys.issues });
            void client.invalidateQueries({ queryKey: keys.projects });
            void client.invalidateQueries({ queryKey: ['activity'] });
        },
        onError: (error) => toast(error.message, true),
    });
}

/** Every issue across projects; the board filters client-side so switching projects is instant. */
export const useSkills = (project?: string) =>
    useQuery({
        queryKey: keys.skills(project),
        queryFn: () => api.skills(project),
        retry: false,
    });

export const useIssues = () => useQuery({ queryKey: keys.issues, queryFn: () => api.issues() });

export const useIssue = (project: string | undefined, key: string | undefined) =>
    useQuery({
        queryKey: keys.issue(project ?? '', key ?? ''),
        queryFn: () => api.issue(project as string, key as string),
        enabled: Boolean(project && key),
    });

/**
 * Live updates: the server sends a "change" event whenever anything writes
 * to the database (this dashboard, the CLI, an agent). Refetch then. Falls
 * back to polling every 5s if the stream drops.
 */
export function useLiveUpdates(): 'live' | 'polling' {
    const client = useQueryClient();
    const [mode, setMode] = useState<'live' | 'polling'>('live');
    useEffect(() => {
        let source: EventSource | null = null;
        let poll: ReturnType<typeof setInterval> | undefined;
        let retry: ReturnType<typeof setTimeout> | undefined;
        const refresh = () => void client.invalidateQueries();
        const connect = () => {
            source = new EventSource('/api/changes');
            source.addEventListener('hello', () => {
                setMode('live');
                if (poll) clearInterval(poll);
                poll = undefined;
                refresh();
            });
            source.addEventListener('change', refresh);
            source.onerror = () => {
                source?.close();
                setMode('polling');
                if (!poll) poll = setInterval(refresh, 5000);
                retry = setTimeout(connect, 5000);
            };
        };
        connect();
        return () => {
            source?.close();
            if (poll) clearInterval(poll);
            if (retry) clearTimeout(retry);
        };
    }, [client]);
    return mode;
}

/** Change an issue, updating the board at once and rolling back if the server refuses. */
export function useUpdateIssue() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: ({ project, key, patch }: { project: string; key: string; patch: Partial<Issue> }) =>
            api.update(project, key, patch),
        onMutate: async ({ project, key, patch }) => {
            await client.cancelQueries({ queryKey: keys.issues });
            const before = client.getQueryData<Issue[]>(keys.issues);
            client.setQueryData<Issue[]>(keys.issues, (list) =>
                list?.map((i) => (i.project === project && i.key === key ? { ...i, ...patch } : i))
            );
            return { before };
        },
        onError: (error, _vars, ctx) => {
            if (ctx?.before) client.setQueryData(keys.issues, ctx.before);
            toast(error.message, true);
        },
        onSettled: (_d, _e, { project, key }) => {
            void client.invalidateQueries({ queryKey: keys.issues });
            void client.invalidateQueries({ queryKey: keys.issue(project, key) });
            void client.invalidateQueries({ queryKey: keys.projects });
            void client.invalidateQueries({ queryKey: ['portfolio-board'] });
            void client.invalidateQueries({ queryKey: ['portfolio'] });
            void client.invalidateQueries({ queryKey: keys.portfolios });
        },
    });
}

/** Move a card: new status and/or new order within its column. */
export function useMoveIssue() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: async (move: {
            project: string;
            key: string;
            status: IssueStatus;
            changedStatus: boolean;
            order: string[];
        }) => {
            if (move.changedStatus) await api.update(move.project, move.key, { status: move.status });
            if (move.order.length > 1) await api.reorder(move.project, move.order);
        },
        onError: (error) => toast(error.message, true),
        onSettled: () => {
            void client.invalidateQueries({ queryKey: keys.issues });
            void client.invalidateQueries({ queryKey: keys.projects });
            void client.invalidateQueries({ queryKey: ['portfolio-board'] });
            void client.invalidateQueries({ queryKey: ['portfolio'] });
            void client.invalidateQueries({ queryKey: keys.portfolios });
        },
    });
}

export const useRuns = () => useQuery({ queryKey: keys.runs, queryFn: () => api.runs(), refetchInterval: 2000 });

export const usePreview = (project: string | undefined) =>
    useQuery({
        queryKey: keys.preview(project ?? ''),
        queryFn: () => api.preview(project as string),
        enabled: Boolean(project),
        retry: false,
        refetchInterval: (query) => (query.state.data?.running || query.state.data?.status === 'error' ? 2500 : 5000),
    });

export function usePreviewAction() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: ({ project, action }: { project: string; action: PreviewAction }) =>
            api.previewAction(project, action),
        onSuccess: (data, { project, action }) => {
            const label: Record<PreviewAction, string> = {
                start: 'Preview started',
                stop: 'Preview stopped',
                restart: 'Preview restarted',
            };
            toast(label[action]);
            client.setQueryData(keys.preview(project), data);
            void client.invalidateQueries({ queryKey: keys.preview(project) });
        },
        onError: (error) => toast(error.message, true),
    });
}

export const useProblems = (project?: string) =>
    useQuery({
        queryKey: keys.problems(project),
        queryFn: () => api.problems(project),
        refetchInterval: 10_000,
    });

export const useSessions = (project?: string) =>
    useQuery({
        queryKey: keys.sessions(project),
        queryFn: () => api.sessions(project),
        refetchInterval: 15_000,
    });

export const useSession = (id: string | undefined, enabled = true) =>
    useQuery({
        queryKey: keys.session(id ?? ''),
        queryFn: () => api.session(id as string),
        enabled: Boolean(id) && enabled,
        retry: false,
        refetchInterval: 5000,
    });

const EMPTY_COST: CostTotals = {
    costUsd: 0,
    tokensIn: 0,
    tokensOut: 0,
    tokensCached: 0,
    tokensTotal: 0,
    runs: 0,
};

export const useCosts = (query: { project?: string; by?: CostGroupBy; from?: string; to?: string }) =>
    useQuery({
        queryKey: keys.costs(query),
        queryFn: () => api.costs(query),
    });

export const useApprovals = (status: ApprovalStatus | 'all' = 'pending') =>
    useQuery({
        queryKey: keys.approvals(status),
        queryFn: () => api.approvals({ status }),
        refetchInterval: 10_000,
    });

export function useDecideApproval() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: ({
            id,
            decision,
            note,
        }: {
            id: number;
            decision: import('./types').ApprovalDecision;
            note?: string;
        }) => api.decideApproval(id, decision, note),
        onSuccess: (result) => {
            const label =
                result.decision === 'approve'
                    ? 'Approval approved'
                    : result.decision === 'reject'
                      ? 'Approval rejected'
                      : 'Revision requested';
            toast(label);
            void client.invalidateQueries();
        },
        onError: (error) => toast(error.message, true),
    });
}

export const useBudgets = () =>
    useQuery({
        queryKey: keys.budgets,
        queryFn: () => api.budgets(),
    });

/** Create or update a budget cap; refreshes the bars, problems and costs. */
export function useSaveBudget() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: (input: {
            id?: number;
            scope: BudgetScope;
            target: string;
            monthlyCapUsd: number;
            enabled?: boolean;
        }) =>
            input.id !== undefined
                ? api.updateBudget(input.id, {
                      monthlyCapUsd: input.monthlyCapUsd,
                      ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
                  })
                : api.setBudget({
                      scope: input.scope,
                      target: input.target,
                      monthlyCapUsd: input.monthlyCapUsd,
                      ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
                  }),
        onSuccess: (_status, input) => {
            toast(input.id !== undefined ? 'Budget cap updated' : 'Budget saved');
            void client.invalidateQueries({ queryKey: keys.budgets });
            void client.invalidateQueries({ queryKey: ['problems'] });
            void client.invalidateQueries({ queryKey: ['costs'] });
        },
        onError: (error) => toast(error.message, true),
    });
}

export function useDeleteBudget() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: (id: number) => api.removeBudget(id),
        onSuccess: () => {
            toast('Budget removed');
            void client.invalidateQueries({ queryKey: keys.budgets });
            void client.invalidateQueries({ queryKey: ['problems'] });
        },
        onError: (error) => toast(error.message, true),
    });
}

export function useOverrideBudget() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: (id: number) => api.overrideBudget(id),
        onSuccess: () => {
            toast('Override requested — pending approval');
            void client.invalidateQueries({ queryKey: keys.budgets });
            void client.invalidateQueries({ queryKey: ['problems'] });
        },
        onError: (error) => toast(error.message, true),
    });
}

/** One issue's total cost and tokens (from the project's issue breakdown). */
export const useIssueCost = (project: string | undefined, key: string | undefined) =>
    useQuery({
        queryKey: keys.issueCost(project ?? '', key ?? ''),
        queryFn: async () => {
            const report = await api.costs({ project: project as string, by: 'issue' });
            return report.buckets.find((bucket) => bucket.key === `${project}:${key}`) ?? EMPTY_COST;
        },
        enabled: Boolean(project && key),
    });

export const useChat = (project: string | undefined) =>
    useQuery({
        queryKey: keys.chat(project ?? ''),
        queryFn: () => api.chat(project as string),
        enabled: Boolean(project),
        retry: false,
        refetchInterval: (query) => (query.state.data?.status === 'running' ? 1200 : false),
    });

export function useSendChat(project: string) {
    const client = useQueryClient();
    return useMutation({
        mutationFn: (message: string) => api.sendChat(project, message),
        onSuccess: (data) => {
            client.setQueryData(keys.chat(project), data.chat);
            void client.invalidateQueries({ queryKey: keys.chat(project) });
            void client.invalidateQueries({ queryKey: ['activity'] });
        },
        onError: (error) => toast(error.message, true),
    });
}

export function useResetChat(project: string) {
    const client = useQueryClient();
    return useMutation({
        mutationFn: () => api.resetChat(project),
        onSuccess: (data) => {
            client.setQueryData(keys.chat(project), data);
            void client.invalidateQueries({ queryKey: keys.chat(project) });
            toast('Started a new chat');
        },
        onError: (error) => toast(error.message, true),
    });
}

export const useProblem = (id: string | undefined, enabled = true) =>
    useQuery({
        queryKey: keys.problem(id ?? ''),
        queryFn: () => api.problem(id as string),
        enabled: Boolean(id) && enabled,
        retry: false,
    });

export const useConflictStatus = (project: string | undefined, key: string | undefined, enabled = true) =>
    useQuery({
        queryKey: keys.conflicts(project ?? '', key ?? ''),
        queryFn: () => api.conflictStatus(project as string, key as string),
        enabled: Boolean(project && key) && enabled,
        retry: false,
        refetchInterval: 4000,
    });

export const useConflictFile = (
    project: string | undefined,
    key: string | undefined,
    path: string | undefined,
    enabled = true
) =>
    useQuery({
        queryKey: keys.conflictFile(project ?? '', key ?? '', path ?? ''),
        queryFn: () => api.conflictFile(project as string, key as string, path as string),
        enabled: Boolean(project && key && path) && enabled,
        retry: false,
    });

export const useLatestRun = (project: string | undefined, key: string | undefined) =>
    useQuery({
        queryKey: keys.latestRun(project ?? '', key ?? ''),
        queryFn: async () => (await api.runs(project as string, key as string))[0] ?? null,
        enabled: Boolean(project && key),
        refetchInterval: 1500,
    });

export const useRunEvents = (id: number | undefined) =>
    useQuery({
        queryKey: keys.runEvents(id ?? 0),
        queryFn: () => api.runEvents(id as number),
        enabled: Boolean(id),
        refetchInterval: 1500,
    });

export const useRunFile = (id: number | undefined, name: string) =>
    useQuery({
        queryKey: keys.runFile(id ?? 0, name),
        queryFn: () => api.runFile(id as number, name),
        enabled: Boolean(id),
        retry: false,
        refetchInterval: 3000,
    });

export function useRunAction() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: ({
            project,
            key,
            action,
            note,
        }: {
            project: string;
            key: string;
            action: RunAction;
            note?: string;
        }) => api.action(project, key, action, note),
        onSuccess: (_res, { action }) => {
            const label: Record<RunAction, string> = {
                run: 'Run started',
                resume: 'Resumed',
                verify: 'Verification started',
                merge: 'Merge started',
                clean: 'Cleaning up',
            };
            toast(label[action]);
            void client.invalidateQueries();
        },
        onError: (error) => toast(error.message, true),
    });
}

/** Run an action from the "needs you" inbox and refresh the lists and detail. */
export function useProblemAction() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: async (vars: {
            id: string;
            action: ProblemAction;
            note?: string;
            message?: string;
            amount?: number;
            label?: string;
        }) => {
            const result = await api.problemAction(vars.id, vars.action, vars.note, vars.message, vars.amount);
            return { ...result, label: vars.label };
        },
        onSuccess: (res) => {
            if (res.action === 'override-once') toast('Override requested — pending approval');
            else if (res.action === 'raise-cap') toast('Budget cap raised');
            else toast(res.label ? `${res.label} requested` : 'Action started');
            void client.invalidateQueries();
        },
        onError: (error) => toast(error.message, true),
    });
}

export function useCreateIssue() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: ({ project, input }: { project: string; input: NewIssueInput }) => api.create(project, input),
        onError: (error) => toast(error.message, true),
        onSuccess: (issue) => {
            toast(`Created ${issue.key}`);
            void client.invalidateQueries({ queryKey: keys.issues });
            void client.invalidateQueries({ queryKey: keys.projects });
        },
    });
}

export const useConfigHistory = (project: string | undefined, enabled = true) =>
    useQuery({
        queryKey: keys.configHistory(project),
        queryFn: () => api.configHistory(project),
        enabled: Boolean(project) && enabled,
        retry: false,
    });

export function useRollbackConfigHistory(project: string) {
    const client = useQueryClient();
    return useMutation({
        mutationFn: (id: number) => api.rollbackConfigHistory(id),
        onSuccess: (_result, id) => {
            toast(`Rolled back config history #${id}`);
            void client.invalidateQueries({ queryKey: keys.configHistory(project) });
            void client.invalidateQueries({ queryKey: ['settings', project] });
            void client.invalidateQueries({ queryKey: keys.projects });
            void client.invalidateQueries({ queryKey: ['activity'] });
        },
        onError: (error) => toast(error.message, true),
    });
}

export const useSecrets = (project: string | undefined, enabled = true) =>
    useQuery({
        queryKey: keys.secrets(project ?? ''),
        queryFn: () => api.secrets(project as string),
        enabled: Boolean(project) && enabled,
        retry: false,
    });

export function useSetSecret(project: string) {
    const client = useQueryClient();
    return useMutation({
        mutationFn: (input: { name: string; value: string }) => api.setSecret(project, input.name, input.value),
        onSuccess: (secret) => {
            toast(`Saved secret ${secret.name}`);
            void client.invalidateQueries({ queryKey: keys.secrets(project) });
            void client.invalidateQueries({ queryKey: ['activity'] });
        },
        onError: (error) => toast(error.message, true),
    });
}

export function useRemoveSecret(project: string) {
    const client = useQueryClient();
    return useMutation({
        mutationFn: (name: string) => api.removeSecret(project, name),
        onSuccess: (result) => {
            toast(`Removed secret ${result.name}`);
            void client.invalidateQueries({ queryKey: keys.secrets(project) });
            void client.invalidateQueries({ queryKey: ['activity'] });
        },
        onError: (error) => toast(error.message, true),
    });
}

function invalidateTemplateImport(client: ReturnType<typeof useQueryClient>, projects: string[]) {
    void client.invalidateQueries({ queryKey: keys.templates });
    for (const project of projects) {
        void client.invalidateQueries({ queryKey: keys.agents(project) });
        void client.invalidateQueries({ queryKey: ['settings', project] });
        void client.invalidateQueries({ queryKey: keys.configHistory(project) });
        void client.invalidateQueries({ queryKey: keys.secrets(project) });
    }
    void client.invalidateQueries({ queryKey: keys.routines });
    void client.invalidateQueries({ queryKey: keys.budgets });
    void client.invalidateQueries({ queryKey: keys.goals });
    void client.invalidateQueries({ queryKey: keys.costs({}) });
    void client.invalidateQueries({ queryKey: ['costs'] });
    void client.invalidateQueries({ queryKey: keys.skills() });
    void client.invalidateQueries({ queryKey: keys.projects });
    void client.invalidateQueries({ queryKey: ['activity'] });
}

export const useTemplates = () =>
    useQuery({
        queryKey: keys.templates,
        queryFn: api.templates,
        retry: false,
    });

export function useImportProjectTemplate() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: ({ project, template }: { project: string; template: unknown }) =>
            api.importProjectTemplate(project, template),
        onSuccess: (result) => {
            toast(summarizeTemplateImport(result));
            invalidateTemplateImport(client, [result.project]);
        },
        onError: (error) => toast(error.message, true),
    });
}

export function useImportLibraryTemplate() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: ({ name, project }: { name: string; project: string }) => api.importLibraryTemplate(name, project),
        onSuccess: (result, variables) => {
            toast(summarizeTemplateImport(result));
            invalidateTemplateImport(client, [variables.project]);
        },
        onError: (error) => toast(error.message, true),
    });
}

export function useSaveTemplate() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: ({ name, project }: { name: string; project: string }) => api.saveTemplate(name, { project }),
        onSuccess: (saved) => {
            toast(`Saved template "${saved.name}"`);
            void client.invalidateQueries({ queryKey: keys.templates });
            void client.invalidateQueries({ queryKey: ['activity'] });
        },
        onError: (error) => toast(error.message, true),
    });
}
