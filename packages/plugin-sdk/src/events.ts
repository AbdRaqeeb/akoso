/** Events core publishes. Plugins subscribe with `ctx.on(type, handler)`. */

export type AkosoEvent =
    | { type: 'project.added'; project: string; path: string }
    | { type: 'issue.created'; project: string; key: string; title: string }
    | { type: 'issue.status_changed'; project: string; key: string; from: string; to: string }
    | { type: 'issue.commented'; project: string; key: string; author: string; body: string }
    | { type: 'run.started'; project: string; task: string; runId: number }
    | { type: 'run.state_changed'; project: string; task: string; runId: number; from: string; to: string }
    | { type: 'run.finished'; project: string; task: string; runId: number; state: string; costUsd: number }
    | { type: 'merge.completed'; project: string; task: string; commit: string }
    | { type: 'approval.requested'; id: number; project?: string; kind: string; subject: string }
    | {
          type: 'approval.decided';
          id: number;
          status: string;
          project?: string;
          kind?: string;
          subject?: string;
          decidedBy?: string;
          note?: string;
      }
    | {
          type: 'budget.warning';
          budgetId: number;
          scope: 'agent' | 'project' | 'portfolio';
          target: string;
          project?: string;
          period: string;
          spendUsd: number;
          capUsd: number;
          percent: number;
      }
    | {
          type: 'budget.exceeded';
          budgetId: number;
          scope: 'agent' | 'project' | 'portfolio';
          target: string;
          project?: string;
          period: string;
          spendUsd: number;
          capUsd: number;
          percent: number;
      }
    | { type: 'agent.paused'; project: string; name: string; actor?: string | null }
    | { type: 'agent.resumed'; project: string; name: string; actor?: string | null }
    | { type: 'agent.reassigned'; project: string; from: string; to: string; count: number; issueKeys: string[] }
    | {
          type: 'agent.terminated';
          project: string;
          name: string;
          stoppedRuns: number;
          runIds: number[];
          actor?: string | null;
      };

export type EventType = AkosoEvent['type'];
export type EventOf<T extends EventType> = Extract<AkosoEvent, { type: T }>;
