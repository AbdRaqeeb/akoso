/** `akoso goal`: the mission and project goals — new, list (tree), show, link. */

import { parseArgs } from 'node:util';
import { type Goal, type GoalNode, newGoalServiceFromDb, newIssueServiceFromDb } from '@akoso/core';
import { isAppError } from '@akoso/shared';
import { resolveProject, usageError, withDatabase } from '../context';
import { output } from '../output';

const USAGE = `Usage: akoso goal <command> [options]

  new "Title" [--body TEXT] [-p PROJECT] [--parent ID] [--owner AGENT] [--status S] [--json]
              Without -p this creates the mission (project-less goal).
  list        [-p PROJECT] [--json]     Show the goal tree with issue progress
  show ID     [--json]                  Goal details, chain and linked issues
  link KEY GOAL [-p PROJECT] [--json]   Link an issue to a goal (mission or same-project goal)`;

const common = { project: { type: 'string', short: 'p' }, json: { type: 'boolean' } } as const;

function parseId(value: string | undefined, label: string): number {
    const id = Number(value);
    if (!Number.isInteger(id) || id <= 0) throw usageError(`${label} must be a positive number`);
    return id;
}

function treeLines(nodes: GoalNode[], depth = 0): string[] {
    const lines: string[] = [];
    for (const node of nodes) {
        const indent = depth === 0 ? '' : `${'  '.repeat(depth)}- `;
        const scope = node.project === null ? 'mission' : node.project;
        const progress = `${node.progress.done}/${node.progress.total} (${node.progress.percent}%)`;
        const owner = node.ownerAgent ? `  @${node.ownerAgent}` : '';
        lines.push(`${indent}#${node.id} ${node.title}  [${node.status}]  ${scope}  ${progress}${owner}`);
        lines.push(...treeLines(node.children, depth + 1));
    }
    return lines;
}

function goalLine(goal: Goal): string {
    const scope = goal.project === null ? 'mission' : goal.project;
    return `#${goal.id} ${goal.title} [${goal.status}] ${scope}${goal.ownerAgent ? ` @${goal.ownerAgent}` : ''}`;
}

export function goal(argv: string[]): number {
    const [sub, ...rest] = argv;
    if (!sub || sub === 'help' || sub === '--help' || sub === '-h') {
        output.log(USAGE);
        return sub ? 0 : 2;
    }
    return withDatabase((db) => {
        const service = newGoalServiceFromDb({ DB: db });
        const issues = newIssueServiceFromDb({ DB: db });
        const project = (name: string | undefined) => resolveProject(db, name).project;
        try {
            switch (sub) {
                case 'new': {
                    const { values, positionals } = parseArgs({
                        args: rest,
                        options: {
                            ...common,
                            body: { type: 'string' },
                            parent: { type: 'string' },
                            owner: { type: 'string' },
                            status: { type: 'string' },
                        },
                        allowPositionals: true,
                    });
                    const title = positionals.join(' ').trim();
                    if (!title) throw usageError('usage: akoso goal new "Title" [options]');
                    const created = service.create({
                        title,
                        body: values.body,
                        project: values.project ? project(values.project) : null,
                        parentId: values.parent === undefined ? undefined : parseId(values.parent, 'parent'),
                        ownerAgent: values.owner,
                        status: values.status as Parameters<typeof service.create>[0]['status'],
                    });
                    output.log(values.json ? JSON.stringify(created, null, 2) : `Created goal ${goalLine(created)}`);
                    return 0;
                }
                case 'list': {
                    const { values } = parseArgs({ args: rest, options: common, allowPositionals: false });
                    const tree = service.tree(values.project ? [project(values.project)] : undefined);
                    if (values.json) {
                        output.log(JSON.stringify(tree, null, 2));
                    } else if (!tree.length) {
                        output.log('No goals. Create the mission with `akoso goal new "Title"`.');
                    } else {
                        for (const line of treeLines(tree)) output.log(line);
                    }
                    return 0;
                }
                case 'show': {
                    const { values, positionals } = parseArgs({ args: rest, options: common, allowPositionals: true });
                    const id = parseId(positionals[0], 'goal id');
                    const detail = service.detail(id);
                    if (values.json) {
                        output.log(JSON.stringify(detail, null, 2));
                        return 0;
                    }
                    output.log(goalLine(detail));
                    output.log(
                        `progress ${detail.progress.done}/${detail.progress.total} (${detail.progress.percent}%)`
                    );
                    if (detail.parentId !== null) output.log(`parent goal #${detail.parentId}`);
                    if (detail.body.trim()) output.log(`\n${detail.body.trim()}`);
                    if (detail.chain.length) {
                        output.log(`\nChain:\n${detail.chain.map((g) => `  ${goalLine(g)}`).join('\n')}`);
                    }
                    output.log(
                        detail.issues.length
                            ? `\nLinked issues:\n${detail.issues
                                  .map((issue) => `  ${issue.key.padEnd(8)} ${issue.status.padEnd(11)} ${issue.title}`)
                                  .join('\n')}`
                            : '\nLinked issues: none'
                    );
                    return 0;
                }
                case 'link': {
                    const { values, positionals } = parseArgs({
                        args: rest,
                        options: common,
                        allowPositionals: true,
                    });
                    const [key, rawGoal] = positionals;
                    if (!key || !rawGoal) throw usageError('usage: akoso goal link KEY GOAL [-p PROJECT]');
                    const goalId = parseId(rawGoal, 'goal id');
                    let projectName: string;
                    if (values.project) {
                        projectName = project(values.project);
                    } else {
                        const matches = issues.list({}).filter((issue) => issue.key === key);
                        const only = matches[0];
                        if (matches.length === 1 && only) {
                            projectName = only.project;
                        } else if (matches.length === 0) {
                            throw usageError(`no issue ${key} in any project`, 1);
                        } else {
                            const names = matches.map((issue) => issue.project).join(', ');
                            // Prefer the repo we are in when its project owns the key.
                            let cwdProject = '';
                            try {
                                cwdProject = resolveProject(db).project;
                            } catch {
                                /* not in a registered repo */
                            }
                            const here = matches.find((issue) => issue.project === cwdProject);
                            if (!here)
                                throw usageError(`${key} exists in multiple projects (${names}); pass -p PROJECT`);
                            projectName = here.project;
                        }
                    }
                    const updated = service.linkIssue(projectName, key, goalId);
                    output.log(
                        values.json ? JSON.stringify(updated, null, 2) : `Linked ${updated.key} to goal ${goalId}`
                    );
                    return 0;
                }
                default:
                    throw usageError(`unknown goal command: ${sub}\n\n${USAGE}`);
            }
        } catch (error) {
            if (isAppError(error) && (error.code.startsWith('goal/') || error.code.startsWith('issue/'))) {
                throw usageError(error.message, 1);
            }
            throw error;
        }
    });
}
