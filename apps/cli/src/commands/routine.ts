/** `akoso routine`: list, create, edit, enable/disable, remove and trigger routines. */

import { parseArgs } from 'node:util';
import {
    newRoutineServiceFromDb,
    type Routine,
    type RoutineIssueTemplateInput,
    type RoutineService,
} from '@akoso/core';
import type { Database } from '@akoso/db';
import { resolveProject, usageError, withDatabase } from '../context';
import { output } from '../output';

const USAGE = `Usage: akoso routine <command> [options]

  list [-p PROJECT] [--json]
  new "Name" --cron "* * * * *" [--title TEXT] [--body TEXT] [-p PROJECT]
      [--assignee AGENT] [--labels a,b] [--acceptance a,b] [--priority 0-4]
      [--disabled] [--json]
  show <id|name> [-p PROJECT] [--json]
  edit <id|name> [-p PROJECT] [--name N] [--cron EXPR] [--title T] [--body B]
      [--assignee AGENT|none] [--labels a,b] [--acceptance a,b] [--priority N]
      [--enable | --disable] [--rotate-secret] [--json]
  enable <id|name> [-p PROJECT] [--json]
  disable <id|name> [-p PROJECT] [--json]
  remove <id|name> [-p PROJECT] [--json]
  trigger <id|name> [-p PROJECT] [--payload JSON] [--now ISO] [--json]

Cron expressions have five UTC fields: minute hour day-of-month month day-of-week.
Templates support {{date}} (UTC YYYY-MM-DD) and {{payload.path.to.value}}.
Webhooks: POST /hooks/routines/<id> with X-Akoso-Signature: sha256=<HMAC-SHA256 hex>.`;

const common = {
    project: { type: 'string', short: 'p' },
    json: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
} as const;

function listOf(value: string | undefined): string[] | undefined {
    if (value === undefined) return undefined;
    return value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
}

function priorityOf(value: string | undefined): number | undefined {
    if (value === undefined) return undefined;
    const number = Number(value);
    if (!Number.isInteger(number) || number < 0 || number > 4) {
        throw usageError('--priority must be an integer between 0 and 4');
    }
    return number;
}

function assigneeOf(value: string | undefined): string | null | undefined {
    if (value === undefined) return undefined;
    const trimmed = value.trim();
    return !trimmed || trimmed.toLowerCase() === 'none' ? null : trimmed;
}

function findRoutine(service: RoutineService, db: Database, ref: string | undefined, project?: string): Routine {
    const wanted = ref?.trim();
    if (!wanted) throw usageError('a routine id or name is required');
    let matches: Routine[];
    if (project) {
        const name = resolveProject(db, project).project;
        matches = service
            .list({ project: name })
            .filter((routine) => String(routine.id) === wanted || routine.name === wanted);
    } else {
        const all = service.list({});
        matches = /^\d+$/.test(wanted)
            ? all.filter((routine) => String(routine.id) === wanted)
            : all.filter((routine) => routine.name === wanted);
    }
    if (!matches.length) {
        throw usageError(`no routine ${wanted}${project ? ` in ${project}` : ''}`, 1);
    }
    if (matches.length > 1) {
        const choices = matches.map((routine) => `#${routine.id} ${routine.project}`).join(', ');
        throw usageError(`routine ${wanted} matches several (${choices}); pass -p PROJECT or use the id`, 2);
    }
    return matches[0] as Routine;
}

function summary(routine: Routine): string {
    const bits = [
        `#${routine.id}`.padEnd(4),
        routine.name.padEnd(20),
        `[${routine.project}]`.padEnd(12),
        routine.enabled ? 'enabled ' : 'disabled',
        `cron ${routine.cron}`.padEnd(22),
        routine.assignee ? `@${routine.assignee}` : '@-',
        `title "${routine.issueTemplate.title}"`,
        `last ${routine.lastRunAt ?? 'never'}`,
    ];
    return bits.join('  ');
}

function detailLines(routine: Routine): string[] {
    const template = routine.issueTemplate;
    return [
        `#${routine.id} ${routine.name} (${routine.project})`,
        `  status     ${routine.enabled ? 'enabled' : 'disabled'}`,
        `  cron       ${routine.cron} (UTC)`,
        `  assignee   ${routine.assignee ?? '(none)'}`,
        `  template   ${template.title}`,
        `  body       ${template.body || '(empty)'}`,
        `  labels     ${template.labels.length ? template.labels.join(', ') : '(none)'}`,
        `  acceptance ${template.acceptance.length ? template.acceptance.join('; ') : '(none)'}`,
        `  priority   ${template.priority}`,
        `  last run   ${routine.lastRunAt ?? 'never'}`,
        `  webhook    POST /hooks/routines/${routine.id}`,
        `  secret     ${routine.webhookSecret}`,
        '  signature  X-Akoso-Signature: sha256=<HMAC-SHA256 hex of the raw body>',
    ];
}

function templatePatch(
    before: Routine,
    values: {
        title?: string;
        body?: string;
        labels?: string;
        acceptance?: string;
        priority?: string;
    }
): RoutineIssueTemplateInput | undefined {
    const touches =
        values.title !== undefined ||
        values.body !== undefined ||
        values.labels !== undefined ||
        values.acceptance !== undefined ||
        values.priority !== undefined;
    if (!touches) return undefined;
    return {
        title: values.title ?? before.issueTemplate.title,
        body: values.body ?? before.issueTemplate.body,
        labels: values.labels === undefined ? before.issueTemplate.labels : listOf(values.labels),
        acceptance: values.acceptance === undefined ? before.issueTemplate.acceptance : listOf(values.acceptance),
        priority: priorityOf(values.priority) ?? before.issueTemplate.priority,
    };
}

export function routine(argv: string[]): number {
    const [sub, ...rest] = argv;
    if (!sub || sub === 'help' || sub === '--help' || sub === '-h') {
        output.log(USAGE);
        return sub ? 0 : 2;
    }
    return withDatabase((db) => {
        const service = newRoutineServiceFromDb({ DB: db });
        switch (sub) {
            case 'list': {
                const { values } = parseArgs({ args: rest, options: common, allowPositionals: false });
                const project = values.project ? resolveProject(db, values.project).project : undefined;
                const list = service.list(project ? { project } : {});
                if (values.json) {
                    output.log(JSON.stringify(list, null, 2));
                    return 0;
                }
                if (!list.length) {
                    output.log('No routines yet. Create one with `akoso routine new "Name" --cron "* * * * *"`.');
                    return 0;
                }
                for (const item of list) output.log(summary(item));
                return 0;
            }
            case 'new': {
                const { values, positionals } = parseArgs({
                    args: rest,
                    options: {
                        ...common,
                        cron: { type: 'string' },
                        title: { type: 'string' },
                        body: { type: 'string' },
                        assignee: { type: 'string' },
                        labels: { type: 'string' },
                        acceptance: { type: 'string' },
                        priority: { type: 'string' },
                        disabled: { type: 'boolean' },
                    },
                    allowPositionals: true,
                });
                const name = positionals.join(' ').trim();
                if (!name) throw usageError('usage: akoso routine new "Name" --cron EXPR [options]');
                if (!values.cron) throw usageError('--cron is required (five UTC fields, e.g. "0 9 * * *")');
                const project = resolveProject(db, values.project).project;
                const created = service.create({
                    project,
                    name,
                    cron: values.cron,
                    issueTemplate: {
                        title: values.title ?? name,
                        body: values.body,
                        labels: listOf(values.labels),
                        acceptance: listOf(values.acceptance),
                        priority: priorityOf(values.priority),
                    },
                    assignee: assigneeOf(values.assignee) ?? null,
                    enabled: !values.disabled,
                });
                output.log(values.json ? JSON.stringify(created, null, 2) : `Created routine ${summary(created)}`);
                return 0;
            }
            case 'show': {
                const { values, positionals } = parseArgs({
                    args: rest,
                    options: common,
                    allowPositionals: true,
                });
                const found = findRoutine(service, db, positionals[0], values.project);
                output.log(values.json ? JSON.stringify(found, null, 2) : detailLines(found).join('\n'));
                return 0;
            }
            case 'edit': {
                const { values, positionals } = parseArgs({
                    args: rest,
                    options: {
                        ...common,
                        name: { type: 'string' },
                        cron: { type: 'string' },
                        title: { type: 'string' },
                        body: { type: 'string' },
                        assignee: { type: 'string' },
                        labels: { type: 'string' },
                        acceptance: { type: 'string' },
                        priority: { type: 'string' },
                        enable: { type: 'boolean' },
                        disable: { type: 'boolean' },
                        'rotate-secret': { type: 'boolean' },
                    },
                    allowPositionals: true,
                });
                if (values.enable && values.disable) throw usageError('use either --enable or --disable');
                const before = findRoutine(service, db, positionals[0], values.project);
                const updated = service.update(before.id, {
                    name: values.name,
                    cron: values.cron,
                    issueTemplate: templatePatch(before, {
                        title: values.title,
                        body: values.body,
                        labels: values.labels,
                        acceptance: values.acceptance,
                        priority: values.priority,
                    }),
                    assignee: assigneeOf(values.assignee),
                    enabled: values.enable ? true : values.disable ? false : undefined,
                    rotateSecret: values['rotate-secret'] === true,
                });
                output.log(values.json ? JSON.stringify(updated, null, 2) : `Updated routine ${summary(updated)}`);
                return 0;
            }
            case 'enable':
            case 'disable': {
                const { values, positionals } = parseArgs({
                    args: rest,
                    options: common,
                    allowPositionals: true,
                });
                const before = findRoutine(service, db, positionals[0], values.project);
                const updated = service.update(before.id, { enabled: sub === 'enable' });
                output.log(
                    values.json
                        ? JSON.stringify(updated, null, 2)
                        : `${updated.enabled ? 'Enabled' : 'Disabled'} routine #${updated.id} ${updated.name}`
                );
                return 0;
            }
            case 'remove': {
                const { values, positionals } = parseArgs({
                    args: rest,
                    options: common,
                    allowPositionals: true,
                });
                const before = findRoutine(service, db, positionals[0], values.project);
                service.delete(before.id);
                output.log(
                    values.json
                        ? JSON.stringify({ removed: true, id: before.id }, null, 2)
                        : `Removed routine #${before.id} ${before.name}`
                );
                return 0;
            }
            case 'trigger': {
                const { values, positionals } = parseArgs({
                    args: rest,
                    options: {
                        ...common,
                        payload: { type: 'string' },
                        now: { type: 'string' },
                    },
                    allowPositionals: true,
                });
                const before = findRoutine(service, db, positionals[0], values.project);
                let payload: Record<string, unknown> = {};
                if (values.payload !== undefined) {
                    let parsed: unknown;
                    try {
                        parsed = JSON.parse(values.payload);
                    } catch {
                        throw usageError('--payload must be valid JSON');
                    }
                    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
                        throw usageError('--payload must be a JSON object');
                    }
                    payload = parsed as Record<string, unknown>;
                }
                let now: Date | undefined;
                if (values.now !== undefined) {
                    now = new Date(values.now);
                    if (Number.isNaN(now.getTime()))
                        throw usageError('--now must be an ISO date or epoch milliseconds');
                }
                const result = service.trigger(before.id, { source: 'manual', payload, now, actor: 'cli' });
                if (!result) throw usageError(`routine ${before.name} is disabled`, 1);
                output.log(
                    values.json
                        ? JSON.stringify({ ...result.issue, routine: result.routine }, null, 2)
                        : `Triggered routine #${before.id} ${before.name} -> ${result.issue.key}: ${result.issue.title}`
                );
                return 0;
            }
            default:
                throw usageError(`unknown routine command: ${sub}\n\n${USAGE}`);
        }
    });
}
