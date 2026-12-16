/** Pure goal-tree helpers shared by the goals page and the issue sheet. */

import type { GoalNode, GoalProgress, GoalStatus, Issue } from './types';

export const GOAL_STATUS_LABEL: Record<GoalStatus, string> = {
    active: 'Active',
    paused: 'Paused',
    done: 'Done',
    cancelled: 'Cancelled',
};

export const GOAL_STATUS_TONE: Record<GoalStatus, 'live' | 'wait' | 'done' | 'idle'> = {
    active: 'live',
    paused: 'wait',
    done: 'done',
    cancelled: 'idle',
};

export function progressLabel(progress: GoalProgress): string {
    return `${progress.done}/${progress.total} · ${progress.percent}%`;
}

/** Depth-first flattening, useful for pickers and project lists. */
export function flattenGoalTree(nodes: GoalNode[]): GoalNode[] {
    const out: GoalNode[] = [];
    const visit = (node: GoalNode) => {
        out.push(node);
        for (const child of node.children) visit(child);
    };
    for (const node of nodes) visit(node);
    return out;
}

/** Goals an issue in `project` may link to: the mission and goals of that project. */
export function linkableGoals(nodes: GoalNode[], project: string): GoalNode[] {
    return flattenGoalTree(nodes).filter((goal) => goal.project === null || goal.project === project);
}

/** Distinct project names mentioned in the goal tree (for permissions). */
export function goalProjectNames(nodes: GoalNode[]): string[] {
    const names = new Set<string>();
    for (const goal of flattenGoalTree(nodes)) {
        if (goal.project !== null) names.add(goal.project);
    }
    return [...names];
}

/** Draft issues linked to a goal that would be moved to todo by Approve plan. */
export function draftCountForGoal(issues: Pick<Issue, 'goalId' | 'status' | 'labels'>[], goalId: number): number {
    return issues.filter(
        (issue) => issue.goalId === goalId && issue.status === 'backlog' && issue.labels.includes('draft')
    ).length;
}
