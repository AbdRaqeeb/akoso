import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from './api';
import { toast } from './toast';
import type { Issue, IssueStatus, NewIssueInput, RunAction } from './types';

export const keys = {
    projects: ['projects'] as const,
    issues: ['issues'] as const,
    issue: (project: string, key: string) => ['issue', project, key] as const,
    runs: ['runs'] as const,
    latestRun: (project: string, key: string) => ['runs', project, key] as const,
    run: (id: number) => ['run', id] as const,
    runEvents: (id: number) => ['run-events', id] as const,
    runFile: (id: number, name: string) => ['run-file', id, name] as const,
};

export const useProjects = () => useQuery({ queryKey: keys.projects, queryFn: api.projects });

/** Every issue across projects; the board filters client-side so switching projects is instant. */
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
        },
    });
}

export const useRuns = () => useQuery({ queryKey: keys.runs, queryFn: () => api.runs(), refetchInterval: 2000 });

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
