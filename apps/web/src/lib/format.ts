import type { Tone } from '@/components/ui';
import type { IssueStatus, PipelineRun } from './types';

export interface Column {
    status: IssueStatus;
    label: string;
    tone: Tone;
    /** What the column means, shown on hover and in empty columns. */
    hint: string;
}

/** Board columns, left to right. Blocked is its own lane; cancelled is hidden unless asked for. */
export const COLUMNS: Column[] = [
    { status: 'backlog', label: 'Backlog', tone: 'idle', hint: 'Ideas and drafts, not ready for an agent yet' },
    { status: 'todo', label: 'To do', tone: 'idle', hint: 'Ready: an agent picks these up in order' },
    { status: 'in_progress', label: 'In progress', tone: 'live', hint: 'Being researched, built, checked or fixed' },
    {
        status: 'in_review',
        label: 'In review',
        tone: 'merge',
        hint: 'Verifier running, a question waiting for a reply, or passed and waiting to merge',
    },
    { status: 'done', label: 'Done', tone: 'done', hint: 'Merged' },
    { status: 'blocked', label: 'Blocked', tone: 'wait', hint: 'Needs you, or waiting on something outside' },
];

export const STATUS_LABEL: Record<IssueStatus, string> = {
    backlog: 'Backlog',
    todo: 'To do',
    in_progress: 'In progress',
    in_review: 'In review',
    done: 'Done',
    blocked: 'Blocked',
    cancelled: 'Cancelled',
};

export const PRIORITIES = ['Urgent', 'High', 'Medium', 'Low', 'None'] as const;

export function relativeTime(iso: string | null | undefined): string {
    if (!iso) return '';
    const seconds = Math.round((Date.now() - Date.parse(iso)) / 1000);
    if (Number.isNaN(seconds)) return '';
    if (seconds < 60) return 'just now';
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
    if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
    if (seconds < 86_400 * 30) return `${Math.floor(seconds / 86_400)}d ago`;
    return new Date(iso).toLocaleDateString();
}

export function shortPath(path: string): string {
    if (!path) return '';
    return path.replace(/^\/home\/[^/]+/, '~').replace(/^\/Users\/[^/]+/, '~');
}

export function clockTime(iso: string | undefined): string {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}

export const RUN_ACTIVE: ReadonlySet<string> = new Set([
    'queued',
    'briefing',
    'researching',
    'building',
    'checking',
    'verifying',
    'fixing',
    'merging',
]);

export const RUN_STAGES = ['brief', 'build', 'check', 'verify', 'merge'] as const;
export type RunSector = 'done' | 'live' | 'pending' | 'failed' | 'stopped';

/** Map a run to the five sectors of the pipeline bar. */
export function runSectors(run: Pick<PipelineRun, 'state' | 'step' | 'verdict' | 'checks'>): RunSector[] {
    const idx: Record<string, number> = {
        queued: 0,
        briefing: 0,
        researching: 1,
        building: 1,
        fixing: 1,
        checking: 2,
        built: 3,
        verifying: 3,
        merging: 4,
        passed: 4,
        merged: 5,
    };
    const state = run.state;
    if (state === 'merged') return ['done', 'done', 'done', 'done', 'done'];
    if (state === 'passed') return ['done', 'done', 'done', 'done', 'pending'];
    if (state === 'needs-human' || state === 'failed' || state === 'stopped') {
        const step = String(run.step || '');
        let at = 1;
        if (step.startsWith('merge')) at = 4;
        else if (/verif|integration/.test(step)) at = 3;
        else if (/check/.test(step)) at = 2;
        else if (/brief/.test(step)) at = 0;
        const mark: RunSector = state === 'stopped' ? 'stopped' : 'failed';
        return RUN_STAGES.map((_, i) => (i < at ? 'done' : i === at ? mark : 'pending'));
    }
    const at = idx[state] ?? 0;
    const waiting = state === 'queued' || state === 'built';
    return RUN_STAGES.map((_, i) => (i < at ? 'done' : i === at ? (waiting ? 'pending' : 'live') : 'pending'));
}

export function runStateTone(state?: string): Tone {
    if (!state) return 'idle';
    if (['merged', 'passed'].includes(state)) return 'done';
    if (state === 'failed') return 'bad';
    if (['needs-human', 'waiting', 'stalled', 'blocked'].includes(state)) return 'wait';
    if (state === 'merging') return 'merge';
    if (['queued', 'built', 'stopped'].includes(state)) return 'idle';
    return 'live';
}

export const RUN_STATE_LABEL: Record<string, string> = {
    queued: 'Queued',
    briefing: 'Briefing',
    researching: 'Researching',
    building: 'Building',
    checking: 'Checking',
    verifying: 'Verifying',
    fixing: 'Fixing',
    built: 'Waiting for verifier',
    merging: 'Merging',
    passed: 'Ready to merge',
    merged: 'Merged',
    'needs-human': 'Needs you',
    waiting: 'Waiting for a reply',
    failed: 'Failed',
    stopped: 'Stopped',
    running: 'Running',
    done: 'Done',
};
