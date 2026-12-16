/** Pure helpers for portfolios: org-chart grouping, board column ordering and run labels. */

import type { GoalNode, Issue, PortfolioOrgAgent } from './types';

export interface OrgNode {
    key: string;
    agent: PortfolioOrgAgent;
    children: OrgNode[];
}

export function agentKey(agent: Pick<PortfolioOrgAgent, 'project' | 'name'>): string {
    return `${agent.project}\u0000${agent.name}`;
}

/**
 * Turn the flat agents list into manager trees. A manager resolves to the same
 * project first, then any project; unknown managers and cycles become roots.
 */
export function orgChartRoots(agents: PortfolioOrgAgent[]): OrgNode[] {
    const sorted = [...agents].sort((a, b) => a.project.localeCompare(b.project) || a.name.localeCompare(b.name));
    const nodes = new Map<string, OrgNode>();
    for (const agent of sorted) nodes.set(agentKey(agent), { key: agentKey(agent), agent, children: [] });
    const roots: OrgNode[] = [];
    for (const agent of sorted) {
        const node = nodes.get(agentKey(agent)) as OrgNode;
        const manager = agent.manager?.trim();
        if (!manager || manager === agent.name) {
            roots.push(node);
            continue;
        }
        const sameProjectAgent = sorted.find((item) => item.project === agent.project && item.name === manager);
        const managerAgent = sameProjectAgent ?? sorted.find((item) => item.name === manager);
        const parent = managerAgent ? nodes.get(agentKey(managerAgent)) : undefined;
        if (!parent) {
            roots.push(node);
            continue;
        }
        // Avoid cycles by walking up from the chosen parent.
        let cursor: OrgNode | undefined = parent;
        const seen = new Set<string>([node.key]);
        let cyclic = false;
        while (cursor) {
            if (seen.has(cursor.key)) {
                cyclic = true;
                break;
            }
            seen.add(cursor.key);
            const managerName: string | undefined = cursor.agent.manager?.trim();
            if (!managerName) break;
            cursor = nodes.get(`${cursor.agent.project}\u0000${managerName}`) ?? undefined;
        }
        if (cyclic) roots.push(node);
        else parent.children.push(node);
    }
    return roots;
}

export function flattenOrg(nodes: OrgNode[]): { node: OrgNode; depth: number }[] {
    const out: { node: OrgNode; depth: number }[] = [];
    const visit = (node: OrgNode, depth: number) => {
        out.push({ node, depth });
        for (const child of node.children) visit(child, depth + 1);
    };
    for (const node of nodes) visit(node, 0);
    return out;
}

export function agentWorkLabel(agent: PortfolioOrgAgent): string {
    if (agent.currentTask) return `Working on ${agent.currentTask}`;
    if (agent.paused) return 'Paused';
    if (agent.assignedOpenIssues > 0)
        return `${agent.assignedOpenIssues} open assigned issue${agent.assignedOpenIssues === 1 ? '' : 's'}`;
    return 'Idle';
}

/** Flatten a portfolio goal tree with depth for compact mission views. */
export function flattenPortfolioGoals(nodes: GoalNode[]): { node: GoalNode; depth: number }[] {
    const out: { node: GoalNode; depth: number }[] = [];
    const visit = (node: GoalNode, depth: number) => {
        out.push({ node, depth });
        for (const child of node.children) visit(child, depth + 1);
    };
    for (const node of nodes) visit(node, 0);
    return out;
}

/** Issues sorted into board order (project, position, id). */
export function sortBoardIssues(issues: Issue[]): Issue[] {
    return [...issues].sort((a, b) => a.project.localeCompare(b.project) || a.position - b.position || a.id - b.id);
}
