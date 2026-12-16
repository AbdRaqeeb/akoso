/**
 * Agent tools (T17): the actions an agent can take from inside a run — file a
 * follow-up issue, comment on its own task, mark its task blocked by another
 * issue, or ask a person a question and pause the run. Shared by the CLI
 * (`akoso agent …`) and the MCP server (`akoso mcp`). Heartbeat runs (T23)
 * have no task: `newIssue` works directly, while `comment`/`block` need
 * AKOSO_TASK set to a target issue key.
 */

import { appError, nowIso } from '@akoso/shared';
import { newActivityRepository } from '../repositories/activity';
import { newRunRepository } from '../repositories/run';
import type {
    AgentAskResult,
    AgentContext,
    AgentNewIssueInput,
    AgentTools,
    AgentToolsOptions,
} from '../types/agent-tools';
import type { Comment } from '../types/comment';
import type { Issue } from '../types/issue';
import { newIssueServiceFromDb } from './issue';

const NO_CONTEXT =
    'not inside an Akoso run: AKOSO_PROJECT, AKOSO_TASK and AKOSO_RUN_ID must be set ' +
    '(agent tools only work from inside a run, or with a run environment).';

function required(env: Record<string, string | undefined>, name: string): string {
    const value = env[name]?.trim();
    if (!value) throw appError('agent/no-context', NO_CONTEXT);
    return value;
}

function cleanList(values: string[] | undefined): string[] {
    const out: string[] = [];
    for (const value of values ?? []) {
        for (const part of value.split(',')) {
            const item = part.trim();
            if (item && !out.includes(item)) out.push(item);
        }
    }
    return out;
}

export function newAgentTools(opts: AgentToolsOptions): AgentTools {
    const db = opts.DB;
    const env = opts.env ?? process.env;
    const issues = newIssueServiceFromDb({ DB: db, bus: opts.bus });
    const runs = newRunRepository({ DB: db });
    const activity = newActivityRepository({ DB: db });

    function context(): AgentContext {
        const project = required(env, 'AKOSO_PROJECT');
        const rawRunId = required(env, 'AKOSO_RUN_ID');
        const runId = Number(rawRunId);
        if (!Number.isInteger(runId) || runId <= 0) {
            throw appError('agent/no-context', `AKOSO_RUN_ID must be a positive integer, got "${rawRunId}".`);
        }
        const run = runs.get(runId);
        if (!run) {
            throw appError(
                'agent/no-context',
                `no run ${runId} in the database (AKOSO_RUN_ID=${rawRunId}). ` +
                    'Agent tools only work from inside a run that Akoso recorded.'
            );
        }
        const heartbeat = run.kind === 'heartbeat';
        const envTask = env.AKOSO_TASK?.trim() ?? '';
        let task: string;
        if (heartbeat) {
            task = envTask;
            if (run.project !== project) {
                throw appError(
                    'agent/no-context',
                    `run ${runId} belongs to ${run.project}, but the environment says ${project}. ` +
                        'Check AKOSO_PROJECT and AKOSO_RUN_ID.'
                );
            }
            if (task && !issues.get(project, task)) {
                throw appError(
                    'agent/no-context',
                    `no issue ${task} in ${project} (AKOSO_TASK targets a heartbeat issue key).`
                );
            }
        } else {
            task = required(env, 'AKOSO_TASK');
            if (run.project !== project || run.task !== task) {
                throw appError(
                    'agent/no-context',
                    `run ${runId} belongs to ${run.project}/${run.task}, but the environment says ${project}/${task}. ` +
                        'Check AKOSO_PROJECT, AKOSO_TASK and AKOSO_RUN_ID.'
                );
            }
        }
        const issue = task ? issues.get(project, task) : null;
        const agent =
            env.AKOSO_AGENT?.trim() ||
            (heartbeat ? run.agent?.trim() || '' : '') ||
            issue?.assignee?.trim() ||
            (typeof run.data.agent === 'string' ? run.data.agent.trim() : '') ||
            'agent';
        return { project, task, runId, agent, run };
    }

    function requireTask(ctx: AgentContext, action: string): string {
        if (!ctx.task) {
            throw appError(
                'agent/no-task',
                `this heartbeat run has no task; set AKOSO_TASK to an issue key to ${action}, or use issue new`
            );
        }
        return ctx.task;
    }

    function record(ctx: AgentContext, kind: string, message: string, task = ctx.task, data?: Record<string, unknown>) {
        activity.create({
            project: ctx.project,
            task,
            actor: ctx.agent,
            kind,
            message,
            data,
        });
    }

    function newIssue(input: AgentNewIssueInput): Issue {
        const ctx = context();
        const title = (input.title ?? '').trim();
        if (!title) throw appError('agent/invalid', 'a new issue needs a title');
        const labels = cleanList(input.labels);
        const blocks = cleanList(input.blocks);
        const issue = issues.create(
            {
                project: ctx.project,
                title,
                body: input.body ?? '',
                labels,
                blockedBy: blocks,
                status: 'todo',
                source: 'agent',
                sourceRef: `run:${ctx.runId}`,
                createdBy: ctx.agent,
            },
            ctx.agent
        );
        record(ctx, 'issue.created', `created ${issue.key}: ${issue.title}`, issue.key, { runId: ctx.runId });
        return issue;
    }

    function comment(text: string): Comment {
        const ctx = context();
        const task = requireTask(ctx, 'comment');
        const body = (text ?? '').trim();
        if (!body) throw appError('agent/invalid', 'a comment needs text');
        const made = issues.comment(ctx.project, task, {
            author: ctx.agent,
            authorKind: 'agent',
            body,
            runId: ctx.runId,
        });
        record(ctx, 'issue.commented', `${ctx.agent} commented`);
        return made;
    }

    function block(key: string): Issue {
        const ctx = context();
        const task = requireTask(ctx, 'block');
        const blocker = (key ?? '').trim();
        if (!blocker) throw appError('agent/invalid', 'a blocker needs an issue key');
        const updated = issues.addBlocker(ctx.project, task, blocker, ctx.agent);
        record(ctx, 'issue.blocked', `${task} is blocked by ${blocker}`, task, { blocker });
        return updated;
    }

    function ask(question: string): AgentAskResult {
        const ctx = context();
        const task = requireTask(ctx, 'ask');
        if (ctx.run.kind === 'heartbeat') {
            throw appError('agent/invalid', 'ask is not available from a heartbeat run; file an issue with issue new');
        }
        const text = (question ?? '').trim();
        if (!text) throw appError('agent/invalid', 'a question needs text');
        const made = issues.comment(ctx.project, task, {
            author: ctx.agent,
            authorKind: 'agent',
            body: text,
            runId: ctx.runId,
        });
        const now = nowIso();
        const before = ctx.run.state;
        const role = env.AKOSO_ROLE?.trim() || env.AKOSO_AGENT?.trim();
        const roleSession = role ? ctx.run.data[`${role}_session`] : undefined;
        const sessionId =
            typeof ctx.run.data.session_id === 'string' && ctx.run.data.session_id
                ? ctx.run.data.session_id
                : typeof roleSession === 'string' && roleSession
                  ? roleSession
                  : undefined;
        const run = runs.update(ctx.runId, {
            state: 'waiting',
            step: 'question',
            data: {
                question: text,
                question_at: now,
                question_comment_id: made.id,
                ...(role ? { question_role: role } : {}),
                ...(sessionId ? { session_id: sessionId } : {}),
                answer: null,
                answer_comment_id: null,
                answer_at: null,
            },
            finished: false,
        });
        const issue = issues.get(ctx.project, task);
        if (issue && issue.status !== 'in_review' && issue.status !== 'done' && issue.status !== 'cancelled') {
            issues.update(ctx.project, task, { status: 'in_review' }, ctx.agent);
        }
        if (before !== 'waiting') {
            void opts.bus?.emit({
                type: 'run.state_changed',
                project: run.project,
                task: run.task,
                runId: run.id,
                from: before,
                to: 'waiting',
            });
        }
        record(ctx, 'run.waiting', `${ctx.agent} asked a question`, task, { question: text });
        return { comment: made, run };
    }

    return { context, newIssue, comment, block, ask };
}
