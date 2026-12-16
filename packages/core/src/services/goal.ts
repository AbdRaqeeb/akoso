/**
 * Goals service: mission/parent rules, the visible tree with progress,
 * goal chains for briefs, and linking issues to goals.
 */

import { appError } from '@akoso/shared';
import { newGoalRepository } from '../repositories/goal';
import { newIssueRepository } from '../repositories/issue';
import type { Goal, GoalDetail, GoalFilter, GoalNode, GoalProgress, GoalService, NewGoal } from '../types/goal';
import type { Issue } from '../types/issue';
import type { Repository } from '../types/repository';

export function newGoalService(repo: Pick<Repository, 'goals' | 'issue'>): GoalService {
    const goals = repo.goals;
    const issues = repo.issue;

    function mission(): Goal | null {
        const projectless = goals.list({ project: null });
        return projectless.find((goal) => goal.parentId === null) ?? projectless[0] ?? null;
    }

    function isDescendant(candidateId: number, ancestorId: number): boolean {
        let current = goals.get(candidateId);
        const seen = new Set<number>();
        while (current && !seen.has(current.id)) {
            if (current.id === ancestorId) return true;
            seen.add(current.id);
            current = current.parentId === null ? null : goals.get(current.parentId);
        }
        return false;
    }

    function create(input: NewGoal, actor?: string): Goal {
        const title = input.title.trim();
        if (!title) throw appError('goal/invalid', 'a goal needs a title');
        const project = input.project?.trim() || null;
        let parentId = input.parentId ?? null;
        if (project === null) {
            if (parentId !== null) throw appError('goal/invalid', 'the mission cannot have a parent goal');
            if (mission()) throw appError('goal/conflict', 'the mission already exists; create a project goal');
        } else if (parentId === null) {
            parentId = mission()?.id ?? null;
        } else {
            const parent = goals.get(parentId);
            if (!parent) throw appError('goal/invalid', `parent goal ${parentId} does not exist`);
            if (parent.project !== null && parent.project !== project) {
                throw appError('goal/invalid', `parent goal ${parentId} belongs to ${parent.project}, not ${project}`);
            }
        }
        return goals.create({ ...input, project, parentId, title }, actor);
    }

    function update(id: number, patch: Parameters<GoalService['update']>[1], actor?: string): Goal {
        const before = goals.require(id);
        const next = { ...patch };
        if (patch.title !== undefined && !patch.title.trim()) throw appError('goal/invalid', 'a goal needs a title');
        if (patch.parentId !== undefined) {
            if (before.project === null) {
                if (patch.parentId !== null) {
                    throw appError('goal/invalid', 'the mission cannot have a parent goal');
                }
                next.parentId = null;
            } else {
                const parentId = patch.parentId === null ? (mission()?.id ?? null) : patch.parentId;
                if (parentId !== null) {
                    if (parentId === before.id) throw appError('goal/invalid', 'a goal cannot be its own parent');
                    const parent = goals.get(parentId);
                    if (!parent) throw appError('goal/invalid', `parent goal ${parentId} does not exist`);
                    if (parent.project !== null && parent.project !== before.project) {
                        throw appError(
                            'goal/invalid',
                            `parent goal ${parentId} belongs to ${parent.project}, not ${before.project}`
                        );
                    }
                    if (isDescendant(parentId, before.id)) {
                        throw appError(
                            'goal/invalid',
                            `goal ${parentId} hangs under ${before.id}; that would make a loop`
                        );
                    }
                }
                next.parentId = parentId;
            }
        }
        return goals.update(id, next, actor);
    }

    function buildTree(visibleProjects?: string[]): GoalNode[] {
        const all = goals.list(visibleProjects !== undefined ? { visibleProjects } : {});
        const byId = new Map(all.map((goal) => [goal.id, goal]));
        const direct = new Map<number, { done: number; total: number }>();
        const visible = visibleProjects ? new Set(visibleProjects) : null;
        for (const row of goals.issueCounts()) {
            if (!byId.has(row.goalId)) continue;
            if (visible && !visible.has(row.project)) continue;
            if (row.status === 'cancelled') continue;
            const entry = direct.get(row.goalId) ?? { done: 0, total: 0 };
            entry.total += row.count;
            if (row.status === 'done') entry.done += row.count;
            direct.set(row.goalId, entry);
        }
        const nodes = new Map<number, GoalNode>();
        for (const goal of all) {
            nodes.set(goal.id, {
                ...goal,
                progress: { done: 0, total: 0, percent: 0 },
                children: [],
            });
        }
        const rootMission = mission();
        const missionNode = rootMission && nodes.has(rootMission.id) ? nodes.get(rootMission.id) : undefined;
        const roots: GoalNode[] = [];
        if (missionNode) roots.push(missionNode);
        const attach = (node: GoalNode, parentId: number | null) => {
            if (parentId !== null && parentId !== node.id) {
                const parent = nodes.get(parentId);
                if (parent && !isDescendant(parentId, node.id)) {
                    parent.children.push(node);
                    return;
                }
            }
            // A project goal with no (visible) parent hangs under the mission.
            if (node.project !== null && missionNode && missionNode.id !== node.id) {
                missionNode.children.push(node);
                return;
            }
            roots.push(node);
        };
        for (const goal of all) {
            const node = nodes.get(goal.id);
            if (!node || node.id === missionNode?.id) continue;
            attach(node, goal.parentId);
        }
        const visited = new Set<number>();
        const compute = (node: GoalNode): GoalProgress => {
            if (visited.has(node.id)) return { done: 0, total: 0, percent: 0 };
            visited.add(node.id);
            const own = direct.get(node.id) ?? { done: 0, total: 0 };
            let done = own.done;
            let total = own.total;
            for (const child of node.children) {
                const childProgress = compute(child);
                done += childProgress.done;
                total += childProgress.total;
            }
            node.progress = { done, total, percent: total ? Math.round((done / total) * 100) : 0 };
            return node.progress;
        };
        for (const root of roots) compute(root);
        return roots;
    }

    function findNode(nodes: GoalNode[], id: number): GoalNode | null {
        for (const node of nodes) {
            if (node.id === id) return node;
            const found = findNode(node.children, id);
            if (found) return found;
        }
        return null;
    }

    function chainForGoal(goal: Goal, all?: Goal[]): Goal[] {
        const list = all ?? goals.list();
        const byId = new Map(list.map((g) => [g.id, g]));
        const chain: Goal[] = [];
        const seen = new Set<number>();
        let current: Goal | undefined = byId.get(goal.id) ?? goal;
        while (current && !seen.has(current.id)) {
            chain.push(current);
            seen.add(current.id);
            current = current.parentId === null ? undefined : byId.get(current.parentId);
        }
        chain.reverse();
        const rootMission = mission();
        if (rootMission && chain[0]?.id !== rootMission.id) {
            const withoutMission = chain.filter((g) => g.id !== rootMission.id);
            return [rootMission, ...withoutMission];
        }
        return chain;
    }

    function goalChain(issue: Pick<Issue, 'goalId'>): Goal[] {
        const all = goals.list();
        const missionGoal = all.find((goal) => goal.project === null && goal.parentId === null) ?? null;
        if (issue.goalId === null || issue.goalId === undefined) return missionGoal ? [missionGoal] : [];
        const linked = all.find((goal) => goal.id === issue.goalId);
        if (!linked) return missionGoal ? [missionGoal] : [];
        return chainForGoal(linked, all);
    }

    function detail(id: number, visibleProjects?: string[]): GoalDetail {
        const goal = goals.require(id);
        if (visibleProjects && goal.project !== null && !visibleProjects.includes(goal.project)) {
            throw appError('goal/not-found', `no goal ${id}`);
        }
        const tree = buildTree(visibleProjects);
        const node = findNode(tree, id);
        if (!node) throw appError('goal/not-found', `no goal ${id}`);
        const chain = chainForGoal(goal);
        const visible = visibleProjects ? new Set(visibleProjects) : null;
        const linked = issues.list({ goalId: id }).filter((issue) => !visible || visible.has(issue.project));
        return { ...goal, progress: node.progress, chain, issues: linked };
    }

    function linkIssue(project: string, issueKey: string, goalId: number, actor?: string): Issue {
        issues.require(project, issueKey);
        const goal = goals.require(goalId);
        if (goal.project !== null && goal.project !== project) {
            throw appError('goal/invalid', `goal ${goalId} belongs to ${goal.project}, not ${project}`);
        }
        return issues.update(project, issueKey, { goalId }, actor);
    }

    function unlinkIssue(project: string, issueKey: string, actor?: string): Issue {
        issues.require(project, issueKey);
        return issues.update(project, issueKey, { goalId: null }, actor);
    }

    return {
        create,
        get: goals.get,
        require: goals.require,
        list: (filter?: GoalFilter) => goals.list(filter),
        tree: buildTree,
        detail,
        update,
        delete: (id: number) => goals.delete(id),
        goalChain,
        linkIssue,
        unlinkIssue,
        mission,
    };
}

/** Build a goal service directly from a DB handle (CLI and tests). */
export function newGoalServiceFromDb({ DB }: { DB: Parameters<typeof newGoalRepository>[0]['DB'] }): GoalService {
    return newGoalService({
        goals: newGoalRepository({ DB }),
        issue: newIssueRepository({ DB }),
    });
}
