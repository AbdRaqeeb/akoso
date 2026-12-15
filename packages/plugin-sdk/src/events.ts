/** Events core publishes. Plugins subscribe with `ctx.on(type, handler)`. */

export type AlakosoEvent =
    | { type: 'project.added'; project: string; path: string }
    | { type: 'issue.created'; project: string; key: string; title: string }
    | { type: 'issue.status_changed'; project: string; key: string; from: string; to: string }
    | { type: 'issue.commented'; project: string; key: string; author: string; body: string }
    | { type: 'run.started'; project: string; task: string; runId: number }
    | { type: 'run.state_changed'; project: string; task: string; runId: number; from: string; to: string }
    | { type: 'run.finished'; project: string; task: string; runId: number; state: string; costUsd: number }
    | { type: 'merge.completed'; project: string; task: string; commit: string }
    | { type: 'approval.requested'; id: number; project?: string; kind: string; subject: string }
    | { type: 'approval.decided'; id: number; status: string };

export type EventType = AlakosoEvent['type'];
export type EventOf<T extends EventType> = Extract<AlakosoEvent, { type: T }>;
