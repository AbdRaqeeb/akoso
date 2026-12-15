import type {
    ActivityEvent,
    Comment,
    GitState,
    Issue,
    IssueDetail,
    NewIssueInput,
    Project,
    Run,
    RunAction,
    RunDetail,
    RunEvent,
    Settings,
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
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = (await res.json().catch(() => ({}))) as { message?: string; data?: T };
    if (!res.ok) throw new ApiError(payload.message ?? `${res.status} ${res.statusText}`, res.status);
    return payload.data as T;
}

async function textRequest(path: string): Promise<string> {
    const res = await fetch(path);
    if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as { message?: string };
        throw new ApiError(payload.message ?? `${res.status} ${res.statusText}`, res.status);
    }
    return res.text();
}

const enc = encodeURIComponent;
const issuePath = (project: string, key: string) => `/api/projects/${enc(project)}/issues/${enc(key)}`;

export const api = {
    projects: () => request<Project[]>('GET', '/api/projects'),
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
    activity: (project?: string, limit = 300) => {
        const params = new URLSearchParams({ limit: String(limit) });
        if (project) params.set('project', project);
        return request<{ events: ActivityEvent[] }>('GET', `/api/activity?${params}`);
    },
    git: (project: string) => request<GitState>('GET', `/api/git?project=${enc(project)}`),
    settings: (project: string) => request<Settings>('GET', `/api/settings?project=${enc(project)}`),
    updateSettings: (project: string, patch: Partial<Settings>) =>
        request<Settings>('PATCH', `/api/projects/${enc(project)}/settings`, patch),
};
