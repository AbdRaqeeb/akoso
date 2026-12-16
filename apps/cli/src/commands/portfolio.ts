/** `akoso portfolio`: list, create, show and assign projects to portfolios (T33). */

import { parseArgs } from 'node:util';
import { type AccessUser, newPortfolioServiceFromDb } from '@akoso/core';
import { isAppError } from '@akoso/shared';
import { usageError, withDatabase } from '../context';
import { output } from '../output';

const USAGE = `Usage: akoso portfolio <command> [options]

  list [--json]                                  Show visible portfolios
  new "Name" [--description TEXT] [--mission TITLE] [--body TEXT] [--json]
                                                 Create a portfolio with its mission goal
  show ID [--json]                               Projects, mission, budget, agents and counts
  add-project PORTFOLIO PROJECT [--json]         Assign a project to a portfolio
  remove-project PORTFOLIO PROJECT [--json]      Move a project back to the default portfolio
  delete PORTFOLIO [--json]                      Delete an empty non-default portfolio`;

const CLI_ADMIN: AccessUser = { id: 'cli', name: 'cli', email: 'cli@localhost', role: 'admin' };

function summaryLine(item: {
    id: string;
    name: string;
    projects: string[];
    counts: { open: number; done: number };
}): string {
    return `${item.id.padEnd(16)} ${item.name}  · ${item.projects.length} project${item.projects.length === 1 ? '' : 's'} · ${item.counts.open} open · ${item.counts.done} done`;
}

export function portfolio(argv: string[]): number {
    const [sub, ...rest] = argv;
    if (!sub || sub === 'help' || sub === '--help' || sub === '-h') {
        output.log(USAGE);
        return sub ? 0 : 2;
    }
    return withDatabase((db) => {
        const service = newPortfolioServiceFromDb({ DB: db });
        try {
            switch (sub) {
                case 'list': {
                    const { values } = parseArgs({
                        args: rest,
                        options: { json: { type: 'boolean' } },
                        allowPositionals: false,
                    });
                    const rows = service.list(CLI_ADMIN);
                    if (values.json) {
                        output.log(JSON.stringify(rows, null, 2));
                        return 0;
                    }
                    if (!rows.length) {
                        output.log('No portfolios.');
                        return 0;
                    }
                    for (const row of rows) output.log(summaryLine(row));
                    return 0;
                }
                case 'new': {
                    const { values, positionals } = parseArgs({
                        args: rest,
                        options: {
                            description: { type: 'string' },
                            mission: { type: 'string' },
                            body: { type: 'string' },
                            json: { type: 'boolean' },
                        },
                        allowPositionals: true,
                    });
                    const name = positionals.join(' ').trim();
                    if (!name) throw usageError('usage: akoso portfolio new "Name" [options]');
                    const created = service.create(
                        CLI_ADMIN,
                        {
                            name,
                            description: values.description,
                            missionTitle: values.mission,
                            missionBody: values.body,
                        },
                        'cli'
                    );
                    output.log(
                        values.json
                            ? JSON.stringify(created, null, 2)
                            : `Created portfolio ${created.id} (${created.name})`
                    );
                    return 0;
                }
                case 'show': {
                    const { values, positionals } = parseArgs({
                        args: rest,
                        options: { json: { type: 'boolean' } },
                        allowPositionals: true,
                    });
                    const id = positionals[0];
                    if (!id) throw usageError('usage: akoso portfolio show ID');
                    const detail = service.detail(CLI_ADMIN, id);
                    if (values.json) {
                        output.log(JSON.stringify(detail, null, 2));
                        return 0;
                    }
                    output.log(`${detail.portfolio.name} (${detail.portfolio.id})`);
                    if (detail.portfolio.description) output.log(detail.portfolio.description);
                    output.log(
                        `mission  ${detail.missionGoal ? `#${detail.missionGoal.id} ${detail.missionGoal.title}` : 'none'}`
                    );
                    output.log(
                        `budget   ${detail.budgetStatus ? `$${detail.budgetStatus.spendUsd.toFixed(2)} / $${detail.budgetStatus.capUsd.toFixed(2)} (${detail.budgetStatus.state})` : 'not set'}`
                    );
                    output.log(
                        `issues   ${detail.counts.open} open · ${detail.counts.blocked} blocked · ${detail.counts.done} done`
                    );
                    output.log(
                        `projects ${detail.projects.length ? detail.projects.map((p) => p.name).join(', ') : 'none'}`
                    );
                    if (detail.orgChart.length) {
                        output.log('agents');
                        for (const agent of detail.orgChart) {
                            const manager = agent.manager ? ` manager=${agent.manager}` : '';
                            const task = agent.currentTask ? ` working=${agent.currentTask}` : '';
                            output.log(
                                `  ${agent.project}/${agent.name} ${agent.role}${manager}${task} assigned=${agent.assignedOpenIssues}${agent.paused ? ' paused' : ''}`
                            );
                        }
                    }
                    return 0;
                }
                case 'add-project':
                case 'remove-project': {
                    const { values, positionals } = parseArgs({
                        args: rest,
                        options: { json: { type: 'boolean' } },
                        allowPositionals: true,
                    });
                    const [id, project] = positionals;
                    if (!id || !project) throw usageError(`usage: akoso portfolio ${sub} PORTFOLIO PROJECT`);
                    const portfolioRow =
                        sub === 'add-project'
                            ? service.assignProject(CLI_ADMIN, id, project)
                            : service.unassignProject(CLI_ADMIN, id, project);
                    output.log(
                        values.json
                            ? JSON.stringify(portfolioRow, null, 2)
                            : sub === 'add-project'
                              ? `Assigned ${project} to ${portfolioRow.name}`
                              : `Moved ${project} back to the default portfolio`
                    );
                    return 0;
                }
                case 'delete': {
                    const { values, positionals } = parseArgs({
                        args: rest,
                        options: { json: { type: 'boolean' } },
                        allowPositionals: true,
                    });
                    const id = positionals[0];
                    if (!id) throw usageError('usage: akoso portfolio delete PORTFOLIO');
                    service.remove(CLI_ADMIN, id);
                    output.log(
                        values.json ? JSON.stringify({ removed: true, id }, null, 2) : `Deleted portfolio ${id}`
                    );
                    return 0;
                }
                default:
                    throw usageError(`unknown portfolio command: ${sub}\n\n${USAGE}`);
            }
        } catch (error) {
            if (isAppError(error) && error.code.startsWith('portfolio/')) {
                throw usageError(error.message, 1);
            }
            throw error;
        }
    });
}
