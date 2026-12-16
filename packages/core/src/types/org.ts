/**
 * Org chart types (T34): named agents across visible projects grouped by
 * manager, with their working state and current task.
 */

import type { AccessAction, AccessUser } from './access';
import type { Agent } from './agent';
import type { Issue } from './issue';
import type { PortfolioRepository } from './portfolio';
import type { Run } from './run';

export type OrgAgentStatus = 'working' | 'idle' | 'paused';

export interface OrgTask {
    kind: 'run' | 'issue';
    project: string;
    key: string;
    title: string;
    status: string;
    issueKey?: string;
    runId?: number;
}

export interface OrgManager {
    project: string;
    name: string;
}

export interface OrgAgent {
    /** Stable key: `<project>\u0000<name>`. */
    key: string;
    project: string;
    name: string;
    role: string;
    runner: string;
    model: string;
    paused: boolean;
    status: OrgAgentStatus;
    working: boolean;
    currentTask: OrgTask | null;
    manager: OrgManager | null;
    openAssignedIssues: number;
}

export interface OrgNode extends OrgAgent {
    children: OrgNode[];
}

export interface OrgCounts {
    total: number;
    working: number;
    idle: number;
    paused: number;
}

export interface OrgChart {
    projects: string[];
    portfolioId: string | null;
    agents: OrgAgent[];
    roots: OrgNode[];
    counts: OrgCounts;
}

export interface OrgChartOptions {
    /** Restrict to one project (must be visible). */
    project?: string;
    /** Restrict to projects in a portfolio (intersected with visible projects). */
    portfolio?: string;
}

export interface OrgServiceDeps {
    access: {
        visibleProjects(user: AccessUser): string[];
        assertCan(user: AccessUser, project: string, action: AccessAction): void;
    };
    agents: { list(project: string): Agent[] };
    issues: { list(filter?: { projects?: string[] }): Issue[] };
    runs: { list(filter?: { projects?: string[]; limit?: number }): Run[] };
    portfolios: Pick<PortfolioRepository, 'get' | 'projects' | 'findByTarget'>;
}

export interface OrgService {
    chart(user: AccessUser, options?: OrgChartOptions): OrgChart;
}
