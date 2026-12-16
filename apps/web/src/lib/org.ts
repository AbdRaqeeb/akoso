/** Pure helpers for the org chart page: status labels and task links. */

import type { OrgAgent, OrgTask } from './types';

export const ORG_STATUS_LABEL: Record<OrgAgent['status'], string> = {
    working: 'Working',
    idle: 'Idle',
    paused: 'Paused',
};

export function orgTaskPath(task: OrgTask): string {
    if (task.issueKey) {
        const params = new URLSearchParams({ project: task.project, issue: task.issueKey });
        return `/?${params.toString()}`;
    }
    return `/projects/${encodeURIComponent(task.project)}?tab=runs`;
}

export function orgStatusTone(status: OrgAgent['status']): 'live' | 'wait' | 'idle' {
    if (status === 'working') return 'live';
    if (status === 'paused') return 'wait';
    return 'idle';
}
