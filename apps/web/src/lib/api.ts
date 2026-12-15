import type { Comment, Issue, IssueDetail, NewIssueInput, Project } from './types';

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
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) throw new ApiError(data.error ?? `${res.status} ${res.statusText}`, res.status);
    return data as T;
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
};
