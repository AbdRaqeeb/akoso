/** Live preview: running a project's dev server and reading its log. */

import type { ResolvedProject } from '@akoso/config';

export type PreviewStatusValue = 'running' | 'stopped' | 'error';

export interface Preview {
    project: string;
    pid: number | null;
    port: number;
    command: string;
    url: string;
    cwd: string | null;
    status: string;
    error: string | null;
    logPath: string;
    startedAt: string | null;
    updatedAt: string;
}

export interface PreviewSave {
    project: string;
    pid: number | null;
    port: number;
    command: string;
    url: string;
    cwd: string | null;
    status: string;
    error: string | null;
    logPath: string;
    startedAt: string | null;
    updatedAt?: string;
}

export interface PreviewRepository {
    get(project: string): Preview | undefined;
    list(): Preview[];
    save(input: PreviewSave): Preview;
    remove(project: string): boolean;
}

export interface PreviewStatus {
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
    status: PreviewStatusValue;
    error: string | null;
    startedAt: string | null;
    updatedAt: string | null;
    logPath: string;
    note?: string;
}

export interface PreviewTail {
    project: string;
    path: string;
    running: boolean;
    log: string;
    highlights: string[];
}

export interface PreviewService {
    status(): Promise<PreviewStatus>;
    start(): Promise<PreviewStatus>;
    stop(): Promise<PreviewStatus>;
    restart(): Promise<PreviewStatus>;
    tail(lines?: number): Promise<PreviewTail>;
}

export interface PreviewContext {
    previews: PreviewRepository;
    project: ResolvedProject;
    /** Parent folder for preview logs. Default `<data>/previews`. */
    previewsRoot?: string;
}

export interface PreviewPayload {
    project: string;
    title: string;
    command: string[];
    cwd: string;
    logPath: string;
}
