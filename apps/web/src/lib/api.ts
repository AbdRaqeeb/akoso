import type {
    ActivityEvent,
    Agent,
    AgentReassignResult,
    AgentTerminateResult,
    ApiKeySummary,
    Approval,
    ApprovalDecision,
    ApprovalDecisionResult,
    ApprovalStatus,
    ApprovePlanResult,
    BudgetScope,
    BudgetStatus,
    ChatSendResult,
    ChatView,
    Comment,
    ConfigHistoryEntry,
    ConfigHistoryRollbackResult,
    ConflictFileDetail,
    ConflictResolution,
    ConflictStatus,
    CostGroupBy,
    CostReport,
    CreatedApiKey,
    CreatedInvite,
    GitState,
    Goal,
    GoalDetail,
    GoalNode,
    InviteInfo,
    Issue,
    IssueDetail,
    NewGoalInput,
    NewIssueInput,
    NewPortfolioInput,
    NewRoutineInput,
    OrgChart,
    PasswordResetLink,
    PendingInvite,
    PlanStartResult,
    PluginsResponse,
    Portfolio,
    PortfolioBoard,
    PortfolioDetail,
    PortfolioPatchInput,
    PortfolioSummary,
    PreviewAction,
    PreviewState,
    Problem,
    ProblemAction,
    ProblemDetail,
    Project,
    ProjectMember,
    ProjectRole,
    ProjectTemplate,
    ResetInfo,
    Routine,
    RoutinePatchInput,
    RoutineTriggerResult,
    Run,
    RunAction,
    RunDetail,
    RunEvent,
    SearchKind,
    SearchResults,
    SecretMetadata,
    SessionDetail,
    SessionList,
    Settings,
    SetupStatus,
    SkillsList,
    TemplateImportResult,
    TemplateLibrarySummary,
    User,
} from './types';

export class ApiError extends Error {
    constructor(
        message: string,
        readonly status: number
    ) {
        super(message);
    }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(path, {
        method,
        credentials: 'same-origin',
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = (await res.json().catch(() => ({}))) as { message?: string; data?: T };
    if (!res.ok) throw new ApiError(payload.message ?? `${res.status} ${res.statusText}`, res.status);
    return payload.data as T;
}

async function textRequest(path: string): Promise<string> {
    const res = await fetch(path, { credentials: 'same-origin' });
    if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as { message?: string };
        throw new ApiError(payload.message ?? `${res.status} ${res.statusText}`, res.status);
    }
    return res.text();
}

function errorMessage(payload: unknown, fallback: string): string {
    if (payload && typeof payload === 'object') {
        const p = payload as { message?: unknown; error?: unknown };
        if (typeof p.message === 'string' && p.message) return p.message;
        if (typeof p.error === 'string' && p.error) return p.error;
        if (p.error && typeof p.error === 'object') {
            const nested = p.error as { message?: unknown };
            if (typeof nested.message === 'string' && nested.message) return nested.message;
        }
    }
    return fallback;
}

/** better-auth replies with its own JSON shape, not Akoso's `{ message, data }` wrapper. */
async function signIn(email: string, password: string): Promise<void> {
    const res = await fetch('/api/auth/sign-in/email', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password }),
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(errorMessage(payload, `${res.status} ${res.statusText}`), res.status);
}

const enc = encodeURIComponent;
const issuePath = (project: string, key: string) => `/api/projects/${enc(project)}/issues/${enc(key)}`;
const conflictsPath = (project: string, key: string) => `${issuePath(project, key)}/conflicts`;
const encodeFilePath = (path: string) => path.split('/').map(enc).join('/');

export const api = {
    setupStatus: () => request<SetupStatus>('GET', '/api/setup'),
    setup: (input: { name: string; email: string; password: string; code?: string }) =>
        request<User>('POST', '/api/setup', input),
    me: () => request<User>('GET', '/api/me'),
    updateMe: (input: { name: string }) => request<User>('PATCH', '/api/me', input),
    changePassword: (input: { currentPassword: string; newPassword: string }) =>
        request<{ ok: true }>('POST', '/api/me/password', input),
    signIn,
    logout: () => request<{ ok: true }>('POST', '/api/logout'),
    inviteInfo: (token: string) => request<InviteInfo>('GET', `/api/invites/${enc(token)}`),
    acceptInvite: (token: string, input: { password: string; name?: string }) =>
        request<User>('POST', `/api/invites/${enc(token)}/accept`, input),
    resetInfo: (token: string) => request<ResetInfo>('GET', `/api/password-reset/${enc(token)}`),
    resetPassword: (token: string, password: string) =>
        request<User>('POST', `/api/password-reset/${enc(token)}`, { password }),

    users: () => request<User[]>('GET', '/api/users'),
    createInvite: (input: { email: string; name?: string; admin?: boolean }) =>
        request<CreatedInvite>('POST', '/api/users', input),
    invites: () => request<PendingInvite[]>('GET', '/api/users/invites'),
    removeUser: (idOrEmail: string) => request<{ removed: true }>('DELETE', `/api/users/${enc(idOrEmail)}`),
    resetUserPassword: (idOrEmail: string) =>
        request<PasswordResetLink>('POST', `/api/users/${enc(idOrEmail)}/reset-password`),
    apiKeys: () => request<ApiKeySummary[]>('GET', '/api/keys'),
    createApiKey: (name?: string) => request<CreatedApiKey>('POST', '/api/keys', name ? { name } : {}),
    revokeApiKey: (id: string) => request<{ revoked: true }>('DELETE', `/api/keys/${enc(id)}`),

    agents: (project: string) => request<Agent[]>('GET', `/api/projects/${enc(project)}/agents`),
    agent: (project: string, name: string) =>
        request<Agent>('GET', `/api/projects/${enc(project)}/agents/${enc(name)}`),
    setAgentPaused: (project: string, name: string, paused: boolean) =>
        request<Agent>('PATCH', `/api/projects/${enc(project)}/agents/${enc(name)}`, { paused }),
    pauseAgent: (project: string, name: string) =>
        request<Agent>('POST', `/api/projects/${enc(project)}/agents/${enc(name)}/pause`),
    resumeAgent: (project: string, name: string) =>
        request<Agent>('POST', `/api/projects/${enc(project)}/agents/${enc(name)}/resume`),
    reassignAgent: (project: string, name: string, to: string) =>
        request<AgentReassignResult>('POST', `/api/projects/${enc(project)}/agents/${enc(name)}/reassign`, { to }),
    terminateAgent: (project: string, name: string) =>
        request<AgentTerminateResult>('POST', `/api/projects/${enc(project)}/agents/${enc(name)}/terminate`),

    skills: (project?: string) => request<SkillsList>('GET', `/api/skills${project ? `?project=${enc(project)}` : ''}`),
    projectTemplate: (project: string) => request<ProjectTemplate>('GET', `/api/projects/${enc(project)}/template`),
    importProjectTemplate: (project: string, template: unknown) =>
        request<TemplateImportResult>('POST', `/api/projects/${enc(project)}/template/import`, { template }),
    templates: () => request<TemplateLibrarySummary[]>('GET', '/api/templates'),
    template: (name: string) => request<ProjectTemplate>('GET', `/api/templates/${enc(name)}`),
    saveTemplate: (name: string, input: { template?: ProjectTemplate; project?: string }) =>
        request<TemplateLibrarySummary>('POST', '/api/templates', { name, ...input }),
    importLibraryTemplate: (name: string, project: string) =>
        request<TemplateImportResult>('POST', `/api/templates/${enc(name)}/import`, { project }),

    members: (project: string) => request<ProjectMember[]>('GET', `/api/projects/${enc(project)}/members`),
    addMember: (project: string, input: { email?: string; userId?: string; role: ProjectRole }) =>
        request<ProjectMember>('POST', `/api/projects/${enc(project)}/members`, input),
    updateMember: (project: string, userId: string, role: ProjectRole) =>
        request<ProjectMember>('PATCH', `/api/projects/${enc(project)}/members/${enc(userId)}`, { role }),
    removeMember: (project: string, userId: string) =>
        request<{ removed: true }>('DELETE', `/api/projects/${enc(project)}/members/${enc(userId)}`),

    projects: () => request<Project[]>('GET', '/api/projects'),
    portfolios: () => request<PortfolioSummary[]>('GET', '/api/portfolios'),
    portfolio: (id: string) => request<PortfolioDetail>('GET', `/api/portfolios/${enc(id)}`),
    createPortfolio: (input: NewPortfolioInput) => request<Portfolio>('POST', '/api/portfolios', input),
    updatePortfolio: (id: string, patch: PortfolioPatchInput) =>
        request<Portfolio>('PATCH', `/api/portfolios/${enc(id)}`, patch),
    deletePortfolio: (id: string) => request<{ removed: true }>('DELETE', `/api/portfolios/${enc(id)}`),
    setPortfolioProjects: (id: string, projects: string[]) =>
        request<PortfolioDetail>('PUT', `/api/portfolios/${enc(id)}/projects`, { projects }),
    assignPortfolioProject: (id: string, project: string) =>
        request<PortfolioDetail>('POST', `/api/portfolios/${enc(id)}/projects/${enc(project)}`),
    unassignPortfolioProject: (id: string, project: string) =>
        request<PortfolioDetail>('DELETE', `/api/portfolios/${enc(id)}/projects/${enc(project)}`),
    portfolioBoard: (id: string, query: { project?: string; status?: string; text?: string; limit?: number } = {}) => {
        const params = new URLSearchParams();
        if (query.project) params.set('project', query.project);
        if (query.status) params.set('status', query.status);
        if (query.text) params.set('text', query.text);
        if (query.limit !== undefined) params.set('limit', String(query.limit));
        const q = params.toString();
        return request<PortfolioBoard>('GET', `/api/portfolios/${enc(id)}/board${q ? `?${q}` : ''}`);
    },
    goals: () => request<GoalNode[]>('GET', '/api/goals'),
    goal: (id: number) => request<GoalDetail>('GET', `/api/goals/${id}`),
    createGoal: (input: NewGoalInput) => request<Goal>('POST', '/api/goals', input),
    updateGoal: (id: number, patch: Partial<NewGoalInput>) => request<Goal>('PATCH', `/api/goals/${id}`, patch),
    deleteGoal: (id: number) => request<{ removed: true }>('DELETE', `/api/goals/${id}`),
    planGoal: (id: number, input: { project?: string } = {}) =>
        request<PlanStartResult>('POST', `/api/goals/${id}/plan`, input),
    approvePlan: (id: number) => request<ApprovePlanResult>('POST', `/api/goals/${id}/approve`, {}),
    routines: (project?: string) =>
        request<Routine[]>('GET', project ? `/api/projects/${enc(project)}/routines` : '/api/routines'),
    createRoutine: (project: string, input: NewRoutineInput) =>
        request<Routine>('POST', `/api/projects/${enc(project)}/routines`, input),
    updateRoutine: (project: string, id: number, patch: RoutinePatchInput) =>
        request<Routine>('PATCH', `/api/projects/${enc(project)}/routines/${id}`, patch),
    deleteRoutine: (project: string, id: number) =>
        request<{ removed: true }>('DELETE', `/api/projects/${enc(project)}/routines/${id}`),
    triggerRoutine: (project: string, id: number, payload?: Record<string, unknown>) =>
        request<RoutineTriggerResult>(
            'POST',
            `/api/projects/${enc(project)}/routines/${id}/trigger`,
            payload === undefined ? {} : { payload }
        ),
    issues: (project?: string) => request<Issue[]>('GET', `/api/issues${project ? `?project=${enc(project)}` : ''}`),
    issue: (project: string, key: string) => request<IssueDetail>('GET', issuePath(project, key)),
    create: (project: string, input: NewIssueInput) =>
        request<Issue>('POST', `/api/projects/${enc(project)}/issues`, input),
    update: (project: string, key: string, patch: Partial<Issue>) =>
        request<Issue>('PATCH', issuePath(project, key), patch),
    reorder: (project: string, keys: string[]) =>
        request<{ ok: true }>('POST', `/api/projects/${enc(project)}/issues/reorder`, { keys }),
    comment: (project: string, key: string, body: string) =>
        request<Comment>('POST', `${issuePath(project, key)}/comments`, { body }),
    addBlocker: (project: string, key: string, blocker: string) =>
        request<Issue>('POST', `${issuePath(project, key)}/blockers`, { key: blocker }),
    removeBlocker: (project: string, key: string, blocker: string) =>
        request<Issue>('DELETE', `${issuePath(project, key)}/blockers/${enc(blocker)}`),
    action: (project: string, key: string, action: RunAction, note?: string) =>
        request<{ ok: true; action: RunAction }>(
            'POST',
            `${issuePath(project, key)}/run`,
            note === undefined ? { action } : { action, note }
        ),
    problems: (project?: string) =>
        request<Problem[]>('GET', `/api/problems${project ? `?project=${enc(project)}` : ''}`),
    problem: (id: string) => request<ProblemDetail>('GET', `/api/problems/${enc(id)}`),
    problemAction: (id: string, action: ProblemAction, note?: string, message?: string, amount?: number) =>
        request<{ ok: true; action: ProblemAction }>('POST', `/api/problems/${enc(id)}/action`, {
            action,
            ...(note === undefined ? {} : { note }),
            ...(message === undefined ? {} : { message }),
            ...(amount === undefined ? {} : { amount }),
        }),
    conflictStatus: (project: string, key: string) => request<ConflictStatus>('GET', conflictsPath(project, key)),
    conflictFile: (project: string, key: string, path: string) =>
        request<ConflictFileDetail>('GET', `${conflictsPath(project, key)}/files/${encodeFilePath(path)}`),
    resolveConflict: (
        project: string,
        key: string,
        path: string,
        input: { resolution: ConflictResolution; content?: string }
    ) => request<ConflictStatus>('PUT', `${conflictsPath(project, key)}/files/${encodeFilePath(path)}`, input),
    startConflict: (project: string, key: string) =>
        request<ConflictStatus>('POST', `${conflictsPath(project, key)}/start`),
    finishConflict: (project: string, key: string, input?: { message?: string; next?: 'merge' | 'verify' }) =>
        request<ConflictStatus>('POST', `${conflictsPath(project, key)}/finish`, input),
    abortConflict: (project: string, key: string) =>
        request<ConflictStatus>('POST', `${conflictsPath(project, key)}/abort`),
    preview: (project: string, lines = 300) =>
        request<PreviewState>('GET', `/api/projects/${enc(project)}/preview?lines=${lines}`),
    previewAction: (project: string, action: PreviewAction) =>
        request<PreviewState>('POST', `/api/projects/${enc(project)}/preview`, { action }),
    chat: (project: string) => request<ChatView>('GET', `/api/projects/${enc(project)}/chat`),
    sendChat: (project: string, message: string) =>
        request<ChatSendResult>('POST', `/api/projects/${enc(project)}/chat`, { message }),
    resetChat: (project: string) => request<ChatView>('DELETE', `/api/projects/${enc(project)}/chat`),
    runs: (project?: string, task?: string) => {
        const params = new URLSearchParams();
        if (project) params.set('project', project);
        if (task) params.set('task', task);
        const query = params.toString();
        return request<Run[]>('GET', `/api/runs${query ? `?${query}` : ''}`);
    },
    run: (id: number) => request<RunDetail>('GET', `/api/runs/${id}`),
    runEvents: (id: number, after = 0) => request<RunEvent[]>('GET', `/api/runs/${id}/events?after=${after}`),
    runFile: (id: number, name: string) => textRequest(`/api/runs/${id}/files/${enc(name)}`),
    sessions: (project?: string) =>
        request<SessionList>('GET', `/api/sessions${project ? `?project=${enc(project)}` : ''}`),
    session: (id: string) => request<SessionDetail>('GET', `/api/sessions/${enc(id)}`),
    plugins: () => request<PluginsResponse>('GET', '/api/plugins'),
    costs: (query: { project?: string; by?: CostGroupBy; from?: string; to?: string } = {}) => {
        const params = new URLSearchParams();
        if (query.project) params.set('project', query.project);
        if (query.by) params.set('by', query.by);
        if (query.from) params.set('from', query.from);
        if (query.to) params.set('to', query.to);
        const q = params.toString();
        return request<CostReport>('GET', `/api/costs${q ? `?${q}` : ''}`);
    },
    budgets: (project?: string) =>
        request<BudgetStatus[]>('GET', `/api/budgets${project ? `?project=${enc(project)}` : ''}`),
    setBudget: (input: { scope: BudgetScope; target: string; monthlyCapUsd: number; enabled?: boolean }) =>
        request<BudgetStatus>('POST', '/api/budgets', input),
    updateBudget: (id: number, patch: { monthlyCapUsd?: number; enabled?: boolean }) =>
        request<BudgetStatus>('PATCH', `/api/budgets/${id}`, patch),
    removeBudget: (id: number) => request<{ removed: true }>('DELETE', `/api/budgets/${id}`),
    overrideBudget: (id: number) => request<Approval>('POST', `/api/budgets/${id}/override`, {}),
    org: (params: { project?: string; portfolio?: string } = {}) => {
        const search = new URLSearchParams();
        if (params.project) search.set('project', params.project);
        if (params.portfolio) search.set('portfolio', params.portfolio);
        const q = search.toString();
        return request<OrgChart>('GET', `/api/org${q ? `?${q}` : ''}`);
    },
    search: (q: string, params: { limit?: number; kinds?: SearchKind[] } = {}) => {
        const search = new URLSearchParams({ q });
        if (params.limit !== undefined) search.set('limit', String(params.limit));
        if (params.kinds?.length) search.set('kinds', params.kinds.join(','));
        return request<SearchResults>('GET', `/api/search?${search.toString()}`);
    },
    approvals: (params: { status?: ApprovalStatus | 'all'; project?: string; kind?: string } = {}) => {
        const search = new URLSearchParams();
        if (params.status) search.set('status', params.status);
        if (params.project) search.set('project', params.project);
        if (params.kind) search.set('kind', params.kind);
        const q = search.toString();
        return request<Approval[]>('GET', `/api/approvals${q ? `?${q}` : ''}`);
    },
    approval: (id: number) => request<Approval>('GET', `/api/approvals/${id}`),
    decideApproval: (id: number, decision: ApprovalDecision, note?: string) =>
        request<ApprovalDecisionResult>('POST', `/api/approvals/${id}/decide`, {
            decision,
            ...(note === undefined ? {} : { note }),
        }),
    activity: (project?: string, limit = 300) => {
        const params = new URLSearchParams({ limit: String(limit) });
        if (project) params.set('project', project);
        return request<{ events: ActivityEvent[] }>('GET', `/api/activity?${params}`);
    },
    git: (project: string) => request<GitState>('GET', `/api/git?project=${enc(project)}`),
    settings: (project: string) => request<Settings>('GET', `/api/settings?project=${enc(project)}`),
    updateSettings: (project: string, patch: Partial<Settings>) =>
        request<Settings>('PATCH', `/api/projects/${enc(project)}/settings`, patch),
    secrets: (project: string) => request<SecretMetadata[]>('GET', `/api/projects/${enc(project)}/secrets`),
    setSecret: (project: string, name: string, value: string) =>
        request<SecretMetadata>('POST', `/api/projects/${enc(project)}/secrets`, { name, value }),
    removeSecret: (project: string, name: string) =>
        request<{ removed: true; name: string }>('DELETE', `/api/projects/${enc(project)}/secrets/${enc(name)}`),
    configHistory: (project?: string, limit = 100) => {
        const params = new URLSearchParams({ limit: String(limit) });
        if (project) params.set('project', project);
        return request<ConfigHistoryEntry[]>('GET', `/api/config/history?${params.toString()}`);
    },
    rollbackConfigHistory: (id: number) =>
        request<ConfigHistoryRollbackResult>('POST', `/api/config/history/${id}/rollback`, {}),
};
