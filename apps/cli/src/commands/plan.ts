/** `akoso plan <goal>`: run the lead agent read-only and create draft issues for a goal. */

import { parseArgs } from 'node:util';
import { createRepositories, newPlanService } from '@akoso/core';
import { isAppError } from '@akoso/shared';
import { builtins, usageError, withDatabase } from '../context';
import { output } from '../output';

const USAGE = `Usage: akoso plan <goal> [-p project] [--json]

Runs the project's lead agent read-only in the main checkout and creates draft
issues (status backlog, label draft, linked to the goal) with blockers and
suggested assignees, plus a pending plan approval.

  -p, --project NAME   target project for a mission goal (required if several)
  --json               print the result as JSON`;

function parseGoalId(value: string | undefined): number {
    const id = Number(value);
    if (!Number.isInteger(id) || id <= 0) throw usageError('goal id must be a positive number');
    return id;
}

export async function plan(argv: string[]): Promise<number> {
    const { values, positionals } = parseArgs({
        args: argv,
        options: {
            project: { type: 'string', short: 'p' },
            json: { type: 'boolean' },
            help: { type: 'boolean', short: 'h' },
        },
        allowPositionals: true,
    });
    if (values.help) {
        output.log(USAGE);
        return 0;
    }
    const goalId = parseGoalId(positionals[0]);
    return withDatabase(async (db) => {
        const registry = builtins();
        const service = newPlanService({
            db,
            repo: createRepositories(db),
            registry,
            bus: registry.bus,
        });
        try {
            const result = await service.planGoal({
                goalId,
                project: values.project,
                actor: 'cli',
                requestedBy: 'cli',
            });
            if (values.json) {
                output.log(JSON.stringify(result, null, 2));
                return 0;
            }
            output.log(
                `Planned goal #${result.goalId} in ${result.project}: ${result.issues.length} draft issue${
                    result.issues.length === 1 ? '' : 's'
                } (approval #${result.approvalId} pending)`
            );
            for (const issue of result.issues) {
                const blocker = issue.blockedBy.length ? `  blocked by ${issue.blockedBy.join(', ')}` : '';
                const assignee = issue.assignee ? `  @${issue.assignee}` : '';
                output.log(`${issue.key.padEnd(8)} ${issue.title}${assignee}${blocker}`);
            }
            output.log(`Approve the plan in the dashboard or POST /api/goals/${result.goalId}/approve`);
            return 0;
        } catch (error) {
            if (isAppError(error)) throw usageError(error.message, 1);
            throw error;
        }
    });
}
