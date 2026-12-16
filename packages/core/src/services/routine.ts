/**
 * Routine service (T24): validates cron expressions and issue templates,
 * generates webhook secrets, renders `{{date}}` / `{{payload.x}}` on trigger
 * and creates the issue assigned to the routine's agent. The scheduler wakes
 * that agent as an assigned wake on its next tick.
 */

import { randomBytes } from 'node:crypto';
import type { Database } from '@akoso/db';
import { appError, nowIso } from '@akoso/shared';
import { newActivityRepository } from '../repositories/activity';
import { newIssueRepository } from '../repositories/issue';
import { newRoutineRepository } from '../repositories/routine';
import type { ActivityRepository } from '../types/activity';
import type { EventBus } from '../types/events';
import type { IssueRepository } from '../types/issue';
import type {
    Routine,
    RoutineFilter,
    RoutinePatch,
    RoutineRepository,
    RoutineService,
    RoutineSource,
    RoutineTriggerInput,
    RoutineTriggerResult,
    RoutineUpdate,
} from '../types/routine';
import { normalizeRoutineTemplate, renderRoutineTemplate, validateRoutineCron } from '../types/routine';

export interface RoutineServiceDeps {
    routines: RoutineRepository;
    issue: IssueRepository;
    activity?: ActivityRepository;
    bus?: EventBus;
}

const newSecret = (): string => randomBytes(32).toString('hex');

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

function cleanAssignee(assignee: string | null | undefined): string | null {
    if (assignee === undefined || assignee === null) return null;
    const trimmed = assignee.trim();
    return trimmed || null;
}

function cleanName(value: string): string {
    const trimmed = value.trim();
    if (!trimmed) throw appError('routine/invalid', 'a routine needs a name');
    return trimmed;
}

function nowDate(value: Date | number | undefined): Date {
    const date = value === undefined ? new Date() : new Date(value);
    if (Number.isNaN(date.getTime())) throw appError('routine/invalid', 'invalid routine trigger time');
    return date;
}

function sameMinute(a: string | null, b: string): boolean {
    if (!a) return false;
    const left = new Date(a);
    const right = new Date(b);
    if (Number.isNaN(left.getTime()) || Number.isNaN(right.getTime())) return a.slice(0, 16) === b.slice(0, 16);
    return (
        left.getUTCFullYear() === right.getUTCFullYear() &&
        left.getUTCMonth() === right.getUTCMonth() &&
        left.getUTCDate() === right.getUTCDate() &&
        left.getUTCHours() === right.getUTCHours() &&
        left.getUTCMinutes() === right.getUTCMinutes()
    );
}

export function newRoutineService(deps: RoutineServiceDeps): RoutineService {
    const routines = deps.routines;
    const issues = deps.issue;
    const activity = deps.activity;
    const bus = deps.bus;

    function get(id: number): Routine | null {
        return routines.get(id);
    }

    function require(id: number): Routine {
        return routines.require(id);
    }

    function list(filter?: RoutineFilter): Routine[] {
        return routines.list(filter);
    }

    function create(input: Parameters<RoutineService['create']>[0], actor?: string | null): Routine {
        const project = input.project?.trim();
        if (!project) throw appError('routine/invalid', 'a routine needs a project');
        const name = cleanName(input.name);
        const cron = validateRoutineCron(input.cron);
        const template = normalizeRoutineTemplate(input.issueTemplate);
        const secret = input.webhookSecret?.trim() || newSecret();
        return routines.create(
            {
                project,
                name,
                cron,
                webhookSecret: secret,
                issueTemplate: template,
                assignee: cleanAssignee(input.assignee),
                enabled: input.enabled !== false,
                createdBy: input.createdBy ?? actor ?? null,
            },
            actor ?? input.createdBy ?? null
        );
    }

    function update(id: number, patch: RoutinePatch, actor?: string | null): Routine {
        const before = routines.require(id);
        const next: RoutineUpdate = {};
        if (patch.name !== undefined) next.name = cleanName(patch.name);
        if (patch.cron !== undefined) next.cron = validateRoutineCron(patch.cron);
        if (patch.issueTemplate !== undefined) next.issueTemplate = normalizeRoutineTemplate(patch.issueTemplate);
        if (patch.assignee !== undefined) next.assignee = cleanAssignee(patch.assignee);
        if (patch.enabled !== undefined) next.enabled = patch.enabled;
        if (patch.rotateSecret) next.webhookSecret = newSecret();
        if (Object.keys(next).length === 0) return before;
        return routines.update(id, next, actor ?? undefined);
    }

    function trigger(id: number, input: RoutineTriggerInput = {}): RoutineTriggerResult | null {
        const routine = routines.require(id);
        if (!routine.enabled) {
            throw appError('routine/disabled', `routine ${routine.name} is disabled`);
        }
        const source: RoutineSource = input.source ?? 'manual';
        const date = nowDate(input.now);
        const at = nowIso(date);
        if (source === 'cron' && sameMinute(routine.lastRunAt, at)) return null;
        const payload = isRecord(input.payload) ? input.payload : {};
        const rendered = renderRoutineTemplate(routine.issueTemplate, {
            date: date.toISOString().slice(0, 10),
            payload,
        });
        if (!rendered.title.trim()) {
            throw appError('routine/invalid', 'routine template title is empty after rendering');
        }
        const actor = input.actor?.trim() || `routine:${routine.name}`;
        const issue = issues.create(
            {
                project: routine.project,
                title: rendered.title,
                body: rendered.body,
                acceptance: rendered.acceptance,
                labels: rendered.labels,
                priority: rendered.priority,
                status: 'todo',
                assignee: routine.assignee,
                source: 'routine',
                sourceRef: `routine:${routine.id}`,
            },
            actor
        );
        const updated = routines.markRun(routine.id, at);
        activity?.create({
            project: routine.project,
            task: issue.key,
            actor,
            kind: 'routine.triggered',
            message: `routine ${routine.name} (${source}) created ${issue.key}: ${issue.title}`,
            data: {
                routineId: routine.id,
                routine: routine.name,
                source,
                issueId: issue.id,
                issueKey: issue.key,
                assignee: routine.assignee,
            },
        });
        void bus?.emit({ type: 'issue.created', project: issue.project, key: issue.key, title: issue.title });
        return { routine: updated, issue, source };
    }

    return {
        get,
        require,
        list,
        create,
        update,
        delete: (id: number) => routines.delete(id),
        trigger,
    };
}

/** Build a routine service directly from a database handle (CLI, scheduler, tests). */
export function newRoutineServiceFromDb({ DB, bus }: { DB: Database; bus?: EventBus }): RoutineService {
    return newRoutineService({
        routines: newRoutineRepository({ DB }),
        issue: newIssueRepository({ DB }),
        activity: newActivityRepository({ DB }),
        bus,
    });
}
