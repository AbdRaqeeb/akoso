/** `akoso approvals` and `akoso approve|reject|revise <id> [--note]` (T26). */

import { parseArgs } from 'node:util';
import { getProject, loadSettings } from '@akoso/config';
import {
    type Approval,
    createRepositories,
    newApprovalDecisionService,
    newApprovalRepository,
    requesterAgentOf,
    telemetryFromSettings,
} from '@akoso/core';
import { isAppError } from '@akoso/shared';
import { builtins, usageError, withDatabase } from '../context';
import { output } from '../output';

const USAGE = `Usage: akoso approvals [--all] [-p project] [--kind K] [--json]

  approvals [--json]                 List pending approvals
  approvals --all [--json]           Include recently decided approvals
  approve <id> [--note TEXT] [--json]  Approve a pending request
  reject <id> [--note TEXT] [--json]   Reject a pending request
  revise <id> --note TEXT [--json]     Send a revision note to the requester`;

function parseId(value: string | undefined): number {
    const id = Number(value);
    if (!Number.isInteger(id) || id <= 0) throw usageError('approval id must be a positive number');
    return id;
}

function summaryOf(approval: Approval): string {
    const payload = approval.payload;
    const summary = typeof payload.summary === 'string' ? payload.summary.trim() : '';
    if (summary) return summary;
    if (approval.note?.trim()) return approval.note.trim();
    if (approval.kind === 'budget') {
        const scope = typeof payload.budgetScope === 'string' ? payload.budgetScope : '';
        const target = typeof payload.budgetTarget === 'string' ? payload.budgetTarget : '';
        const period = typeof payload.period === 'string' ? payload.period : '';
        if (scope || target || period) return `${scope} ${target} ${period}`.trim();
    }
    return approval.subject;
}

function approvalLine(approval: Approval): string {
    const who = requesterAgentOf(approval) ?? approval.requestedBy ?? '-';
    const project = approval.project ?? 'global';
    const created = approval.createdAt.slice(0, 16).replace('T', ' ');
    return `${String(approval.id).padStart(4)}  ${approval.kind.padEnd(6)} ${approval.status.padEnd(8)} ${project.padEnd(12)} ${approval.subject.padEnd(24)} ${who.padEnd(12)} ${summaryOf(approval)}  ${created}`;
}

export function approvals(argv: string[]): number {
    if (argv.includes('--help') || argv.includes('-h')) {
        output.log(USAGE);
        return 0;
    }
    const { values } = parseArgs({
        args: argv,
        options: {
            json: { type: 'boolean' },
            all: { type: 'boolean' },
            project: { type: 'string', short: 'p' },
            kind: { type: 'string' },
            status: { type: 'string' },
        },
        allowPositionals: false,
    });
    return withDatabase((db) => {
        const project = values.project ? getProject(db, values.project) : null;
        if (values.project && !project) throw usageError(`unknown project: ${values.project}`);
        const repo = newApprovalRepository({ DB: db });
        const status = values.status?.trim();
        const rows = repo.list({
            ...(project ? { project: project.name } : {}),
            ...(values.kind?.trim() ? { kind: values.kind.trim() } : {}),
            ...(status && status !== 'all' ? { status: status as Approval['status'] } : {}),
            ...(!values.all && !status ? { status: 'pending' as const } : {}),
            limit: 200,
        });
        if (values.json) {
            output.log(JSON.stringify(rows, null, 2));
            return 0;
        }
        if (!rows.length) {
            output.log(
                values.all || status
                    ? 'No approvals.'
                    : 'No pending approvals. Decisions are recorded in the dashboard inbox.'
            );
            return 0;
        }
        for (const row of rows) output.log(approvalLine(row));
        return 0;
    });
}

type Decision = 'approve' | 'reject' | 'revise';

function decideCommand(decision: Decision) {
    return async (argv: string[]): Promise<number> => {
        if (argv.includes('--help') || argv.includes('-h')) {
            output.log(USAGE);
            return 0;
        }
        const { values, positionals } = parseArgs({
            args: argv,
            options: {
                note: { type: 'string' },
                json: { type: 'boolean' },
            },
            allowPositionals: true,
        });
        const id = parseId(positionals[0]);
        const note = values.note?.trim();
        if (decision === 'revise' && !note) {
            throw usageError('revise needs --note "what should change"');
        }
        return withDatabase(async (db) => {
            const registry = builtins();
            const repo = createRepositories(db);
            const service = newApprovalDecisionService({
                db,
                repo,
                registry,
                bus: registry.bus,
                telemetry: telemetryFromSettings(loadSettings()),
            });
            try {
                const result = await service.decide(id, {
                    decision,
                    ...(values.note !== undefined ? { note: values.note } : {}),
                    decidedBy: 'cli',
                });
                if (values.json) {
                    output.log(JSON.stringify(result, null, 2));
                    return 0;
                }
                const verb =
                    decision === 'approve' ? 'Approved' : decision === 'reject' ? 'Rejected' : 'Revision requested for';
                const detail: string[] = [];
                if (result.effects.issues?.length) {
                    detail.push(
                        `${result.effects.issues.length} issue${result.effects.issues.length === 1 ? '' : 's'} moved to todo`
                    );
                }
                if (result.effects.agent) detail.push(`created agent ${result.effects.agent.name}`);
                else if (result.effects.file) detail.push(result.effects.file);
                if (result.effects.run) detail.push(`run ${result.effects.run.id}: ${result.effects.run.state}`);
                if (result.effects.wakeAgent) detail.push(`wake queued for ${result.effects.wakeAgent}`);
                output.log(
                    `${verb} approval #${result.approval.id} (${result.approval.kind} ${result.approval.subject})${detail.length ? ` — ${detail.join(', ')}` : ''}`
                );
                return 0;
            } catch (error) {
                if (isAppError(error)) throw usageError(error.message, 1);
                throw error;
            }
        });
    };
}

export const approve = decideCommand('approve');
export const reject = decideCommand('reject');
export const revise = decideCommand('revise');
