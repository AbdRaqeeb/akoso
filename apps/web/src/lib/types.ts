/** Shapes returned by the API (apps/server). */

export const STATUSES = ['backlog', 'todo', 'in_progress', 'in_review', 'done', 'blocked', 'cancelled'] as const;
export type IssueStatus = (typeof STATUSES)[number];

export interface Issue {
    id: number;
    project: string;
    key: string;
    title: string;
    body: string;
    acceptance: string[];
    status: IssueStatus;
    priority: number;
    assignee: string | null;
    parentKey: string | null;
    goalId: number | null;
    source: string;
    sourceRef: string | null;
    position: number;
    lockedBy: string | null;
    lockedAt: string | null;
    labels: string[];
    blockedBy: string[];
    blockedReason: string | null;
    blockedAt: string | null;
    createdAt: string;
    updatedAt: string;
    closedAt: string | null;
}

export interface Comment {
    id: number;
    author: string;
    authorKind: 'human' | 'agent' | 'system';
    body: string;
    runId: number | null;
    createdAt: string;
}

export interface IssueDetail extends Issue {
    comments: Comment[];
    openBlockers: string[];
}

export interface Project {
    name: string;
    path: string;
    mode: 'managed' | 'track';
    portfolioId?: string;
    exists: boolean;
    counts: Record<IssueStatus, number>;
}

export interface NewIssueInput {
    title: string;
    body?: string;
    status?: IssueStatus;
    priority?: number;
    labels?: string[];
    acceptance?: string[];
    assignee?: string;
    goalId?: number | null;
}

export const GOAL_STATUSES = ['active', 'paused', 'done', 'cancelled'] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];

export interface Goal {
    id: number;
    project: string | null;
    portfolioId?: string | null;
    parentId: number | null;
    title: string;
    body: string;
    status: GoalStatus;
    ownerAgent: string | null;
    createdBy: string | null;
    updatedBy: string | null;
    createdAt: string;
    updatedAt: string;
}

export interface GoalProgress {
    done: number;
    total: number;
    percent: number;
}

export interface GoalNode extends Goal {
    progress: GoalProgress;
    children: GoalNode[];
}

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'revision';
export type ApprovalDecision = 'approve' | 'reject' | 'revise';

export interface Approval {
    id: number;
    project: string | null;
    kind: string;
    status: ApprovalStatus;
    subject: string;
    payload: Record<string, unknown>;
    requestedBy: string | null;
    requesterAgent?: string | null;
    decidedBy: string | null;
    note: string | null;
    createdAt: string;
    decidedAt: string | null;
}

export interface ApprovalDecisionResult {
    approval: Approval;
    decision: ApprovalDecision;
    effects?: {
        kind?: string;
        decision?: ApprovalDecision;
        wakeAgent?: string | null;
        file?: string;
        [key: string]: unknown;
    };
}

export interface GoalDetail extends Goal {
    progress: GoalProgress;
    chain: Goal[];
    issues: Issue[];
    plan?: { pendingApproval: Approval | null; drafts: Issue[] };
}

export interface PlanStartResult {
    goalId: number;
    project: string;
    started: boolean;
}

export interface ApprovePlanResult {
    goalId: number;
    approvalId: number | null;
    approval: Approval | null;
    issues: Issue[];
}

export interface NewGoalInput {
    title: string;
    body?: string;
    project?: string | null;
    portfolioId?: string;
    parentId?: number | null;
    status?: GoalStatus;
    ownerAgent?: string | null;
}

export interface RoutineIssueTemplate {
    title: string;
    body: string;
    acceptance: string[];
    labels: string[];
    priority: number;
}

export interface RoutineIssueTemplateInput {
    title: string;
    body?: string;
    acceptance?: string[];
    labels?: string[];
    priority?: number;
}

export interface Routine {
    id: number;
    project: string;
    name: string;
    cron: string;
    webhookSecret: string;
    issueTemplate: RoutineIssueTemplate;
    assignee: string | null;
    enabled: boolean;
    lastRunAt: string | null;
    createdBy: string | null;
    updatedBy: string | null;
    createdAt: string;
    updatedAt: string;
}

export interface NewRoutineInput {
    name: string;
    cron: string;
    issueTemplate: RoutineIssueTemplateInput;
    assignee?: string | null;
    enabled?: boolean;
}

export interface RoutinePatchInput {
    name?: string;
    cron?: string;
    issueTemplate?: RoutineIssueTemplateInput;
    assignee?: string | null;
    enabled?: boolean;
    rotateSecret?: boolean;
}

export interface RoutineTriggerResult extends Issue {
    issue: Issue;
    routine: Routine;
}

export type RunState =
    | 'queued'
    | 'briefing'
    | 'researching'
    | 'building'
    | 'checking'
    | 'verifying'
    | 'fixing'
    | 'built'
    | 'merging'
    | 'passed'
    | 'merged'
    | 'needs-human'
    | 'waiting'
    | 'failed'
    | 'stopped';

export interface CheckInfo {
    state?: string;
    exit?: number;
    durationS?: number;
    log?: string;
    tail?: string;
}

export interface RunEvent {
    ts: string;
    actor: string;
    kind: string;
    text: string;
    detail?: unknown;
}

export interface Run {
    id: number;
    project: string;
    task: string;
    kind: string;
    agent: string | null;
    issueId: number | null;
    state: RunState | string;
    step: string | null;
    branch: string | null;
    worktree: string | null;
    artifactDir: string | null;
    costUsd: number;
    data: Record<string, unknown>;
    startedAt: string;
    updatedAt: string;
    finishedAt: string | null;
}

export interface RunDetail extends Run {
    events: RunEvent[];
}

export interface PipelineRun {
    state: string;
    step?: string | null;
    verdict?: 'PASS' | 'FAIL' | null;
    checks?: Record<string, CheckInfo> | null;
}

export type RunAction = 'run' | 'resume' | 'verify' | 'merge' | 'clean';

export interface ActivityEvent {
    ts: string;
    project: string;
    task: string;
    tone: 'good' | 'bad' | 'warn' | 'info';
    text: string;
}

export interface GitState {
    project: string;
    git: {
        branch?: string;
        head?: string;
        short?: string;
        subject?: string;
        when?: string;
        clean?: boolean;
        changes?: number;
        status?: string[];
        remote?: string;
        remoteLink?: string;
        upstream?: string;
        ahead?: number | null;
        behind?: number | null;
        worktrees?: number;
        branchCount?: number;
    };
    remotes?: { name: string; url: string; link: string }[];
    branches?: { name: string; sha: string; current: boolean }[];
    worktrees?: { path: string; branch: string; head: string }[];
}

export interface McpServerConfig {
    command: string;
    args?: string[];
    env?: Record<string, string>;
}

export interface Agent {
    project: string;
    name: string;
    role: string;
    runner: string;
    model: string;
    skills: string[];
    manager: string | null;
    timeoutMin: number;
    heartbeatMin: number;
    wakeTriggers: string[];
    mcp: Record<string, McpServerConfig>;
    instructions: string;
    paused: boolean;
    source: 'file' | 'config';
    lastHeartbeatAt: string | null;
    lastWakeAt: string | null;
    createdAt: string;
    updatedAt: string;
}

export interface AgentReassignResult {
    from: string;
    to: string;
    count: number;
    keys: string[];
    issues: Issue[];
}

export interface AgentTerminateResult {
    agent: Agent;
    stoppedRuns: number;
    runIds: number[];
    pids: number[];
}

export interface AgentSetting {
    runner: string;
    model: string;
    timeout_min: number;
}

export interface SecretMetadata {
    id: number;
    project: string;
    name: string;
    createdBy: string | null;
    updatedBy: string | null;
    createdAt: string;
    updatedAt: string;
}

export interface Settings {
    project: string;
    agents: Record<string, AgentSetting>;
    limits: { autopilot: boolean; auto_merge: boolean };
    fallbacks: { runner: string; model: string }[];
    policy: Record<string, string[]>;
    runners: string[];
}

export type ConfigHistoryTarget = 'config' | 'agent' | 'settings';

export interface ConfigHistoryEntry {
    id: number;
    project: string | null;
    target: ConfigHistoryTarget;
    path: string;
    snapshot: string;
    previous: string | null;
    diff: string;
    who: string | null;
    action: string;
    message: string;
    createdAt: string;
}

export interface ConfigHistoryRollbackResult {
    entry: ConfigHistoryEntry;
    restored: ConfigHistoryEntry;
}

export interface User {
    id: string;
    name: string;
    email: string;
    role: string;
}

export interface SetupStatus {
    needsSetup: boolean;
    hasUsers: boolean;
    loopback: boolean;
    codeRequired: boolean;
}

export interface ProjectMember {
    project: string;
    userId: string;
    role: ProjectRole;
    addedBy: string | null;
    createdAt: string;
    name?: string | null;
    email?: string | null;
}

export const PROJECT_ROLES = ['owner', 'member', 'viewer'] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];

export interface InviteInfo {
    email: string;
    name: string | null;
    admin: boolean;
    expiresAt: string;
}

export interface PendingInvite {
    id: string;
    email: string;
    name: string | null;
    admin: boolean;
    expiresAt: string;
    createdAt: string;
}

export interface CreatedInvite {
    email: string;
    name: string | null;
    admin: boolean;
    token: string;
    url: string;
    expiresAt: string;
    createdAt: string;
}

export interface ResetInfo {
    email: string;
    name: string;
    expiresAt: string;
}

export interface PasswordResetLink {
    email: string;
    token: string;
    url: string;
    expiresAt: string;
}

export interface ApiKeySummary {
    id: string;
    name: string | null;
    userId: string;
    userName: string | null;
    userEmail: string | null;
    start: string | null;
    prefix: string | null;
    createdAt: string;
    lastRequest: string | null;
    enabled: boolean;
    expiresAt: string | null;
}

export interface CreatedApiKey {
    id: string;
    name: string | null;
    key: string;
    start: string | null;
    prefix: string | null;
    createdAt: string;
}

export type ProblemKind =
    | 'merge-conflict'
    | 'merge-hook'
    | 'dirty-base'
    | 'quota'
    | 'budget'
    | 'verification-failed'
    | 'checks-failed'
    | 'integration-failed'
    | 'build-failed'
    | 'needs-human'
    | 'stopped'
    | 'stalled'
    | 'blocked'
    | 'push-failed'
    | 'missing-cli'
    | 'question';

/** Budget details attached to a `budget` problem. */
export interface ProblemBudget {
    budgetId: number;
    scope: BudgetScope;
    target: string;
    period: string;
    spendUsd: number;
    capUsd: number;
    percent: number;
    state: 'warning' | 'exceeded';
}

export type ProblemAction =
    | 'resolve'
    | 'agent-fix'
    | 'answer'
    | 'retry-merge'
    | 'mark-merged'
    | 'merge'
    | 'resume'
    | 'reverify'
    | 'unblock'
    | 'run-fresh'
    | 'clean'
    | 'stash'
    | 'commit-base'
    | 'push'
    | 'stop'
    | 'raise-cap'
    | 'override-once'
    | 'open';

export interface ProblemBlocked {
    reason: string;
    at?: string | null;
}

export interface ProblemSection {
    label: string;
    text: string;
    kind: 'text' | 'code';
}

export interface Problem {
    id: string;
    project: string;
    /** Empty for a project-level problem (`__base__`, `__push__`). */
    task: string;
    kind: ProblemKind;
    headline: string;
    summary: string;
    next: string;
    actions: ProblemAction[];
    primary: ProblemAction;
    excerpt: string;
    title?: string;
    state?: string;
    step?: string | null;
    since?: string | null;
    hasRun: boolean;
    runId?: number | null;
    worktree?: string | null;
    worktreeExists?: boolean;
    branch?: string | null;
    branchExists?: boolean;
    artifactDir?: string | null;
    conflictFiles?: string[];
    question?: string;
    warning?: string;
    blocked?: ProblemBlocked;
    budget?: ProblemBudget;
}

export interface ProblemDetail extends Problem {
    sections: ProblemSection[];
    labels: Record<string, string>;
}

export type ConflictResolution = 'ours' | 'theirs' | 'content' | 'delete';

export interface ConflictStatusFile {
    path: string;
    markers: number;
    resolved: boolean;
}

export interface ConflictStatus {
    project: string;
    task: string;
    base: string;
    branch: string | null;
    worktree: string;
    merging: boolean;
    files: ConflictStatusFile[];
    resolved: string[];
    predicted: string[];
    dirty: string;
    base_dirty: boolean;
    finished?: boolean;
    clean?: boolean;
    commit?: string | null;
    next?: 'merge' | 'verify';
}

export interface ConflictFileDetail {
    path: string;
    ours: string | null;
    theirs: string | null;
    ancestor: string | null;
    working: string | null;
    markers: number;
    binary: boolean;
    too_big: boolean;
}

export type PreviewAction = 'start' | 'stop' | 'restart';

export interface PreviewState {
    project: string;
    configured: boolean;
    command: string;
    url: string;
    port: number;
    pid: number | null;
    pidAlive: boolean;
    portOpen: boolean;
    running: boolean;
    external: boolean;
    status: 'running' | 'stopped' | 'error';
    error: string | null;
    startedAt: string | null;
    updatedAt: string | null;
    logPath: string;
    note?: string;
    log: string;
    highlights: string[];
}

export type ChatRole = 'user' | 'assistant' | 'system';
export type ChatMessageStatus = 'done' | 'running' | 'failed' | 'stopped';
export type ChatStatus = 'idle' | 'running' | 'failed';

export interface ChatMessage {
    id: number;
    project: string;
    role: ChatRole;
    text: string;
    events: RunEvent[];
    costUsd: number;
    inputTokens: number;
    outputTokens: number;
    cacheTokens: number;
    runner: string | null;
    model: string | null;
    sessionId: string | null;
    status: ChatMessageStatus;
    error: string | null;
    author: string;
    authorUserId: string | null;
    createdAt: string;
    updatedAt: string;
}

export interface ChatView {
    project: string;
    status: ChatStatus;
    sessionId: string | null;
    runner: string;
    model: string;
    error: string | null;
    updatedAt: string | null;
    messages: ChatMessage[];
}

export interface ChatSendResult {
    message: ChatMessage;
    chat: ChatView;
}

export type SessionEventRole = 'user' | 'assistant' | 'tool' | (string & {});

export interface SessionEvent {
    ts: string;
    role: SessionEventRole;
    text: string;
}

export interface SessionInfo {
    id: string;
    name: string;
    pid: number | null;
    kind: string;
    status: string;
    busy: boolean;
    live: boolean;
    cwd: string;
    branch: string;
    model: string;
    started: string | null;
    updated: string | null;
    tokensIn: number;
    tokensOut: number;
    cacheRead: number;
    lastText: string;
    lastTool: string;
    file?: string;
    runner: string;
    runnerName: string;
    project: string | null;
}

export interface SessionDetail extends SessionInfo {
    events: SessionEvent[];
}

export interface SessionList {
    sessions: SessionInfo[];
    unregistered: SessionInfo[];
    at: string;
}

export const COST_GROUP_BYS = ['agent', 'issue', 'project', 'model', 'month'] as const;
export type CostGroupBy = (typeof COST_GROUP_BYS)[number];

export interface CostTotals {
    costUsd: number;
    tokensIn: number;
    tokensOut: number;
    tokensCached: number;
    tokensTotal: number;
    runs: number;
}

export interface CostBucket extends CostTotals {
    key: string;
    label: string;
}

export interface CostMonth extends CostTotals {
    month: string;
}

export interface CostReport {
    totals: CostTotals;
    buckets: CostBucket[];
    monthly: CostMonth[];
}

export const BUDGET_SCOPES = ['agent', 'project', 'portfolio'] as const;
export type BudgetScope = (typeof BUDGET_SCOPES)[number];
export type BudgetState = 'ok' | 'warning' | 'exceeded' | 'overridden';

export interface Budget {
    id: number;
    scope: BudgetScope;
    target: string;
    monthlyCapUsd: number;
    enabled: boolean;
    warnedPeriod: string | null;
    exceededPeriod: string | null;
    createdBy: string | null;
    updatedBy: string | null;
    createdAt: string;
    updatedAt: string;
}

export interface BudgetStatus extends Budget {
    period: string;
    spendUsd: number;
    capUsd: number;
    percent: number;
    remainingUsd: number;
    tokensTotal: number;
    state: BudgetState;
    overridden: boolean;
    approvalId: number | null;
}

export interface Skill {
    name: string;
    description: string;
    path: string;
    source: 'shared' | 'repo';
    project?: string;
    frontmatter?: Record<string, string>;
    overriddenBy?: string[];
    usedBy?: string[];
}

export interface SkillsList {
    shared: Skill[];
    repo: Skill[];
}

export interface ActivityItem {
    id: number;
    ts: string;
    project: string | null;
    task: string | null;
    actor: string | null;
    kind: string;
    message: string;
    data: Record<string, unknown>;
}

export interface Portfolio {
    id: string;
    name: string;
    description: string;
    createdBy: string | null;
    updatedBy: string | null;
    createdAt: string;
    updatedAt: string;
}

export interface PortfolioProjectInfo {
    name: string;
    path: string;
    mode: string;
    portfolioId: string;
    counts: Record<IssueStatus, number>;
}

export interface PortfolioStatusCounts {
    total: number;
    open: number;
    inProgress: number;
    blocked: number;
    done: number;
    cancelled: number;
    statuses: Record<IssueStatus, number>;
}

export interface PortfolioOrgAgent {
    project: string;
    name: string;
    role: string;
    runner: string;
    model: string;
    manager: string | null;
    paused: boolean;
    heartbeatMin: number;
    currentTask: string | null;
    assignedOpenIssues: number;
    running: boolean;
}

export interface PortfolioCostSummary {
    period: string;
    spendUsd: number;
    tokensTotal: number;
    runs: number;
}

export interface PortfolioSummary extends Portfolio {
    projects: string[];
    counts: PortfolioStatusCounts;
    mission: Goal | null;
}

export interface PortfolioDetail {
    portfolio: Portfolio;
    projects: PortfolioProjectInfo[];
    missionGoal: Goal | null;
    goalTree: GoalNode[];
    budgetStatus: BudgetStatus | null;
    orgChart: PortfolioOrgAgent[];
    counts: PortfolioStatusCounts;
    activeRuns: Run[];
    recentRuns: Run[];
    activity: ActivityItem[];
    costs: PortfolioCostSummary;
    problems: Problem[];
}

export interface PortfolioBoard {
    portfolio: Portfolio;
    projects: string[];
    issues: Issue[];
}

export interface NewPortfolioInput {
    name: string;
    description?: string;
    missionTitle?: string;
    missionBody?: string;
}

export interface PortfolioPatchInput {
    name?: string;
    description?: string;
    missionTitle?: string;
    missionBody?: string;
}

export type OrgAgentStatus = 'working' | 'idle' | 'paused';

export interface OrgTask {
    kind: 'run' | 'issue';
    project: string;
    key: string;
    title: string;
    status: string;
    issueKey?: string;
    runId?: number;
}

export interface OrgManager {
    project: string;
    name: string;
}

export interface OrgAgent {
    key: string;
    project: string;
    name: string;
    role: string;
    runner: string;
    model: string;
    paused: boolean;
    status: OrgAgentStatus;
    working: boolean;
    currentTask: OrgTask | null;
    manager: OrgManager | null;
    openAssignedIssues: number;
}

export interface OrgNode extends OrgAgent {
    children: OrgNode[];
}

export interface OrgCounts {
    total: number;
    working: number;
    idle: number;
    paused: number;
}

export interface OrgChart {
    projects: string[];
    portfolioId: string | null;
    agents: OrgAgent[];
    roots: OrgNode[];
    counts: OrgCounts;
}

export type SearchKind = 'issues' | 'runs' | 'comments' | 'agents';

export interface SearchHit {
    kind: SearchKind;
    id: number;
    project: string;
    title: string;
    snippet: string;
    timestamp: string | null;
    issueKey?: string;
    task?: string;
    runId?: number;
    commentId?: number;
    agentName?: string;
    status?: string;
    author?: string;
    role?: string;
    runner?: string;
    model?: string;
}

export interface SearchResults {
    issues: SearchHit[];
    runs: SearchHit[];
    comments: SearchHit[];
    agents: SearchHit[];
}

export interface TemplateAgent {
    name: string;
    role: string;
    runner: string;
    model: string;
    skills: string[];
    manager: string | null;
    timeout_min: number;
    heartbeat: number;
    wake_on: string[];
    mcp?: Record<string, McpServerConfig>;
    instructions: string;
}

export interface TemplateSkill {
    name: string;
    files: Record<string, string>;
}

export interface TemplateRoutine {
    name: string;
    cron: string;
    issueTemplate: RoutineIssueTemplate;
    assignee: string | null;
    enabled: boolean;
}

export interface TemplateBudget {
    scope: 'project' | 'agent';
    target: string;
    monthlyCapUsd: number;
    enabled: boolean;
}

export interface ProjectTemplate {
    version: number;
    exportedAt?: string;
    project?: string;
    agents: TemplateAgent[];
    skills: TemplateSkill[];
    routines: TemplateRoutine[];
    policy: Record<string, string[]>;
    budgets: TemplateBudget[];
}

export interface TemplateCounts {
    agents: number;
    skills: number;
    routines: number;
    budgets: number;
    policy: number;
}

export interface TemplateLibrarySummary {
    name: string;
    version: number;
    exportedAt: string | null;
    project: string | null;
    counts: TemplateCounts;
}

export interface TemplateImportResult {
    project: string;
    agents: string[];
    skills: string[];
    routines: { created: string[]; updated: string[] };
    budgets: TemplateBudget[];
    policy: Record<string, string[]>;
    counts: TemplateCounts;
}

export const PANEL_PLACEMENTS = ['overview', 'card', 'project'] as const;
export type PanelPlacement = (typeof PANEL_PLACEMENTS)[number];

export interface PluginPanel {
    id: string;
    title: string;
    placement: PanelPlacement;
    url: string;
}

export interface PluginInfo {
    id: string;
    name: string;
    version: string;
    apiVersion: number;
    panels: PluginPanel[];
}

export interface PluginPanelInfo extends PluginPanel {
    pluginId: string;
    pluginName: string;
}

export interface PluginsResponse {
    plugins: PluginInfo[];
    panels: PluginPanelInfo[];
}
