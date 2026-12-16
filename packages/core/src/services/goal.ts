/**
 * Goals service: per-portfolio mission/parent rules, the visible tree with
 * progress, goal chains for briefs, and linking issues to goals.
 */

import { appError } from '@akoso/shared';
import { newGoalRepository } from '../repositories/goal';
import { newIssueRepository } from '../repositories/issue';
import { newPortfolioRepository } from '../repositories/portfolio';
import type { Goal, GoalDetail, GoalFilter, GoalNode, GoalProgress, GoalService, NewGoal } from '../types/goal';
import type { Issue } from '../types/issue';
import { DEFAULT_PORTFOLIO_ID } from '../types/portfolio';
import type { Repository } from '../types/repository';

export function newGoalService(repo: Pick<Repository, 'goals' | 'issue' | 'portfolios'>): GoalService {
    const goals = repo.goals;
    const issues = repo.issue;
    const portfolios = repo.portfolios;

    function portfolioOfProject(project: string | null): string {
        if (!project) return DEFAULT_PORTFOLIO_ID;
        return portfolios.projectPortfolio(project) ?? DEFAULT_PORTFOLIO_ID;
    }

    function missionForPortfolio(portfolioId: string): Goal | null {
        const projectless = goals.list({ project: null, portfolioId });
        return projectless.find((goal) => goal.parentId === null) ?? projectless[0] ?? null;
    }

    function mission(portfolioId: string = DEFAULT_PORTFOLIO_ID): Goal | null {
        return missionForPortfolio(portfolioId);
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

    function portfolioOfGoal(goal: Goal): string {
        if (goal.project === null) return goal.portfolioId ?? DEFAULT_PORTFOLIO_ID;
        return portfolioOfProject(goal.project);
    }

    function create(input: NewGoal, actor?: string): Goal {
        const title = input.title.trim();
        if (!title) throw appError('goal/invalid', 'a goal needs a title');
        const project = input.project?.trim() || null;
        let parentId = input.parentId ?? null;
        let portfolioId: string | null = null;
        if (project === null) {
            portfolioId = input.portfolioId?.trim() || DEFAULT_PORTFOLIO_ID;
            if (!portfolios.get(portfolioId)) {
                throw appError('goal/invalid', `portfolio ${portfolioId} does not exist`);
            }
            if (parentId !== null) throw appError('goal/invalid', 'the mission cannot have a parent goal');
            if (missionForPortfolio(portfolioId)) {
                throw appError('goal/conflict', 'the mission already exists; create a project goal');
            }
        } else {
            const projectPortfolio = portfolioOfProject(project);
            if (parentId === null) {
                parentId = missionForPortfolio(projectPortfolio)?.id ?? null;
            } else {
                const parent = goals.get(parentId);
                if (!parent) throw appError('goal/invalid', `parent goal ${parentId} does not exist`);
                if (parent.project !== null && parent.project !== project) {
                    throw appError(
                        'goal/invalid',
                        `parent goal ${parentId} belongs to ${parent.project}, not ${project}`
                    );
                }
                if (parent.project === null && parent.portfolioId !== projectPortfolio) {
                    throw appError(
                        'goal/invalid',
                        `parent goal ${parentId} belongs to portfolio ${parent.portfolioId ?? DEFAULT_PORTFOLIO_ID}, not ${project}`
                    );
                }
            }
        }
        return goals.create({ ...input, portfolioId, project, parentId, title }, actor);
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
                const projectPortfolio = portfolioOfProject(before.project);
                const parentId =
                    patch.parentId === null ? (missionForPortfolio(projectPortfolio)?.id ?? null) : patch.parentId;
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
                    if (parent.project === null && parent.portfolioId !== projectPortfolio) {
                        throw appError(
                            'goal/invalid',
                            `parent goal ${parentId} belongs to portfolio ${parent.portfolioId ?? DEFAULT_PORTFOLIO_ID}, not ${before.project}`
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

    function buildTree(visibleProjects?: string[], portfolioFilter?: string): GoalNode[] {
        let all = goals.list(visibleProjects !== undefined ? { visibleProjects } : {});
        const visible = visibleProjects ? new Set(visibleProjects) : null;
        let portfolioProjects: Set<string> | null = null;
        if (portfolioFilter) {
            portfolioProjects = new Set(portfolios.projects(portfolioFilter).map((row) => row.name));
            all = all.filter((goal) =>
                goal.project === null
                    ? goal.portfolioId === portfolioFilter
                    : (portfolioProjects?.has(goal.project) ?? false)
            );
        }
        const byId = new Map(all.map((goal) => [goal.id, goal]));
        const direct = new Map<number, { done: number; total: number }>();
        for (const row of goals.issueCounts()) {
            if (!byId.has(row.goalId)) continue;
            if (visible && !visible.has(row.project)) continue;
            if (portfolioProjects && !portfolioProjects.has(row.project)) continue;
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
        const missions = new Map<string, GoalNode>();
        const roots: GoalNode[] = [];
        for (const goal of all) {
            if (goal.project !== null || goal.parentId !== null) continue;
            const node = nodes.get(goal.id);
            if (!node) continue;
            if (goal.portfolioId) missions.set(goal.portfolioId, node);
            roots.push(node);
        }
        const attach = (node: GoalNode, parentId: number | null) => {
            const project = node.project as string;
            const portfolioId = portfolioOfProject(project);
            const missionNode = missions.get(portfolioId);
            if (parentId !== null && parentId !== node.id) {
                const parent = nodes.get(parentId);
                if (parent && parent.portfolioId === null && parent.project === null) {
                    // Legacy project-less goals without portfolio_id only attach when default.
                    if (portfolioId === DEFAULT_PORTFOLIO_ID) {
                        parent.children.push(node);
                        return;
                    }
                } else if (parent && !isDescendant(parentId, node.id)) {
                    parent.children.push(node);
                    return;
                }
            }
            // A project goal with no (visible) parent hangs under its portfolio mission.
            if (missionNode && missionNode.id !== node.id) {
                missionNode.children.push(node);
                return;
            }
            roots.push(node);
        };
        for (const goal of all) {
            const node = nodes.get(goal.id);
            if (!node || (goal.project === null && goal.parentId === null)) continue;
            if (goal.project === null) {
                // Orphan project-less goal (should not happen): keep as root.
                roots.push(node);
                continue;
            }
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
        const rootMission = missionForPortfolio(portfolioOfGoal(goal));
        if (rootMission && chain[0]?.id !== rootMission.id) {
            const withoutOtherMissions = chain.filter((g) => g.id !== rootMission.id && g.project !== null);
            return [rootMission, ...withoutOtherMissions];
        }
        return chain;
    }

    function goalChain(issue: Pick<Issue, 'goalId'> & { project?: string | null }): Goal[] {
        const all = goals.list();
        const linked =
            issue.goalId === null || issue.goalId === undefined
                ? null
                : (all.find((goal) => goal.id === issue.goalId) ?? null);
        if (!linked) {
            const fallback = issue.project
                ? missionForPortfolio(portfolioOfProject(issue.project))
                : missionForPortfolio(DEFAULT_PORTFOLIO_ID);
            return fallback ? [fallback] : [];
        }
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
        if (goal.project === null && (goal.portfolioId ?? DEFAULT_PORTFOLIO_ID) !== portfolioOfProject(project)) {
            throw appError(
                'goal/invalid',
                `goal ${goalId} belongs to portfolio ${goal.portfolioId ?? DEFAULT_PORTFOLIO_ID}, not ${project}`
            );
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
        portfolios: newPortfolioRepository({ DB }),
    });
}
