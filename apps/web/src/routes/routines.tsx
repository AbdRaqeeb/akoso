/** Routines page: scheduled and webhook issue templates across visible projects. */

import { Link } from '@tanstack/react-router';
import { Clock, Pencil, Play, Plus, Repeat, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { CopyField } from '@/components/copy';
import { Badge, Button, Dialog, Empty, Field, Input, Select, Skeleton, Textarea } from '@/components/ui';
import { PRIORITIES, relativeTime } from '@/lib/format';
import {
    useAgents,
    useCreateRoutine,
    useDeleteRoutine,
    useProjectPermissionsMap,
    useProjects,
    useRoutines,
    useTriggerRoutine,
    useUpdateRoutine,
} from '@/lib/hooks';
import { describeCron, webhookPath } from '@/lib/routines';
import type { Routine, RoutineIssueTemplateInput } from '@/lib/types';

const splitList = (value: string): string[] =>
    value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);

const splitLines = (value: string): string[] =>
    value
        .split(/[\n,]/)
        .map((item) => item.trim())
        .filter(Boolean);

function templateOf(
    title: string,
    body: string,
    labels: string,
    acceptance: string,
    priority: string
): RoutineIssueTemplateInput {
    return {
        title: title.trim(),
        body,
        labels: splitList(labels),
        acceptance: splitLines(acceptance),
        priority: Number(priority),
    };
}

function RoutineDialog({
    open,
    onOpenChange,
    routine,
    projects,
    defaultProject,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    routine: Routine | null;
    projects: string[];
    defaultProject?: string;
}) {
    const create = useCreateRoutine();
    const update = useUpdateRoutine();
    const [project, setProject] = useState(routine?.project ?? defaultProject ?? projects[0] ?? '');
    const [name, setName] = useState(routine?.name ?? '');
    const [cron, setCron] = useState(routine?.cron ?? '0 9 * * *');
    const [title, setTitle] = useState(routine?.issueTemplate.title ?? '');
    const [body, setBody] = useState(routine?.issueTemplate.body ?? '');
    const [labels, setLabels] = useState((routine?.issueTemplate.labels ?? []).join(', '));
    const [acceptance, setAcceptance] = useState((routine?.issueTemplate.acceptance ?? []).join('\n'));
    const [priority, setPriority] = useState(String(routine?.issueTemplate.priority ?? 2));
    const [assignee, setAssignee] = useState(routine?.assignee ?? '');
    const [enabled, setEnabled] = useState(routine?.enabled ?? true);
    const agents = useAgents(project || undefined, open && Boolean(project));
    const agentNames = agents.data?.map((agent) => agent.name) ?? [];
    const busy = create.isPending || update.isPending;
    const canSubmit = Boolean(name.trim() && cron.trim() && title.trim() && project);

    const submit = () => {
        if (!canSubmit) return;
        const issueTemplate = templateOf(title, body, labels, acceptance, priority);
        if (routine) {
            update.mutate(
                {
                    project: routine.project,
                    id: routine.id,
                    patch: {
                        name: name.trim(),
                        cron: cron.trim(),
                        issueTemplate,
                        assignee: assignee.trim() || null,
                        enabled,
                    },
                },
                { onSuccess: () => onOpenChange(false) }
            );
            return;
        }
        create.mutate(
            {
                project,
                input: {
                    name: name.trim(),
                    cron: cron.trim(),
                    issueTemplate,
                    assignee: assignee.trim() || null,
                    enabled,
                },
            },
            { onSuccess: () => onOpenChange(false) }
        );
    };

    return (
        <Dialog
            open={open}
            onOpenChange={onOpenChange}
            title={routine ? `Edit routine #${routine.id}` : 'New routine'}
            description='Triggers create an issue from the template and wake the assigned agent.'
            footer={
                <>
                    <Button variant='ghost' onClick={() => onOpenChange(false)}>
                        Cancel
                    </Button>
                    <Button variant='primary' busy={busy} disabled={!canSubmit} onClick={submit}>
                        {routine ? 'Save routine' : 'Create routine'}
                    </Button>
                </>
            }
        >
            <form
                className='space-y-4'
                onSubmit={(event) => {
                    event.preventDefault();
                    submit();
                }}
            >
                <div className='grid gap-3 sm:grid-cols-2'>
                    <Field label='Name'>
                        <Input
                            autoFocus
                            value={name}
                            onChange={(event) => setName(event.target.value)}
                            placeholder='Daily report'
                        />
                    </Field>
                    <Field label='Project'>
                        <Select value={project} onChange={setProject} aria-label='Project' disabled={Boolean(routine)}>
                            {projects.map((item) => (
                                <option key={item} value={item}>
                                    {item}
                                </option>
                            ))}
                        </Select>
                    </Field>
                </div>
                <Field
                    label='Cron schedule (UTC)'
                    hint='Five fields: minute hour day-of-month month day-of-week. Example: 0 9 * * 1-5'
                >
                    <Input
                        value={cron}
                        onChange={(event) => setCron(event.target.value)}
                        placeholder='*/15 * * * *'
                        className='font-mono'
                    />
                </Field>
                <Field label='Issue title' hint='Supports {{date}} (UTC YYYY-MM-DD) and {{payload.x}}.'>
                    <Input
                        value={title}
                        onChange={(event) => setTitle(event.target.value)}
                        placeholder='Daily report for {{date}}'
                    />
                </Field>
                <Field label='Issue body' hint='Markdown. Webhook JSON fields fill {{payload.x}} paths.'>
                    <Textarea rows={4} value={body} onChange={(event) => setBody(event.target.value)} />
                </Field>
                <div className='grid gap-3 sm:grid-cols-2'>
                    <Field label='Assignee agent' hint='Woken when the routine triggers.'>
                        <Input
                            list='routine-agents'
                            value={assignee}
                            onChange={(event) => setAssignee(event.target.value)}
                            placeholder='builder'
                        />
                        <datalist id='routine-agents'>
                            {agentNames.map((agentName) => (
                                <option key={agentName} value={agentName} />
                            ))}
                        </datalist>
                    </Field>
                    <Field label='Priority'>
                        <Select value={priority} onChange={setPriority} aria-label='Priority'>
                            {PRIORITIES.map((label, index) => (
                                <option key={label} value={String(index)}>
                                    {label}
                                </option>
                            ))}
                        </Select>
                    </Field>
                </div>
                <div className='grid gap-3 sm:grid-cols-2'>
                    <Field label='Labels' hint='Comma separated.'>
                        <Input
                            value={labels}
                            onChange={(event) => setLabels(event.target.value)}
                            placeholder='routine, ops'
                        />
                    </Field>
                    <Field label='Acceptance criteria' hint='One per line.'>
                        <Textarea rows={3} value={acceptance} onChange={(event) => setAcceptance(event.target.value)} />
                    </Field>
                </div>
                <label className='flex items-center gap-2 text-sm text-ink-2'>
                    <input
                        type='checkbox'
                        checked={enabled}
                        onChange={(event) => setEnabled(event.target.checked)}
                        className='size-4 accent-[var(--accent)]'
                    />
                    Enabled (scheduler fires it and the webhook accepts triggers)
                </label>
                <button type='submit' hidden />
            </form>
        </Dialog>
    );
}

function RoutineCard({
    routine,
    canManage,
    busy,
    onEdit,
    onDelete,
    onToggle,
    onTrigger,
}: {
    routine: Routine;
    canManage: boolean;
    busy: boolean;
    onEdit: () => void;
    onDelete: () => void;
    onToggle: () => void;
    onTrigger: () => void;
}) {
    const endpoint =
        typeof window === 'undefined' ? webhookPath(routine) : `${window.location.origin}${webhookPath(routine)}`;
    const template = routine.issueTemplate;
    return (
        <li className='min-w-0 rounded-2xl border border-line bg-surface p-4 sm:p-5'>
            <div className='flex min-w-0 flex-wrap items-start gap-2'>
                <div className='min-w-0 flex-1'>
                    <div className='flex min-w-0 flex-wrap items-center gap-2'>
                        <h2 className='min-w-0 text-[15px] font-semibold text-ink [overflow-wrap:anywhere]'>
                            {routine.name}
                        </h2>
                        <Badge tone={routine.enabled ? 'live' : 'idle'}>
                            {routine.enabled ? 'enabled' : 'disabled'}
                        </Badge>
                        <Link
                            to='/'
                            search={{ project: routine.project }}
                            className='text-xs font-medium text-accent hover:underline'
                        >
                            {routine.project} board →
                        </Link>
                    </div>
                    <p className='mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-ink-2'>
                        <Clock className='size-3.5 shrink-0 text-ink-3' />
                        <code className='font-mono text-xs text-ink'>{routine.cron}</code>
                        <span className='text-ink-3'>· {describeCron(routine.cron)}</span>
                    </p>
                </div>
                <div className='flex shrink-0 flex-wrap items-center gap-1.5'>
                    {canManage && (
                        <Button
                            size='sm'
                            variant='primary'
                            icon={<Play className='size-3.5' />}
                            busy={busy}
                            onClick={onTrigger}
                        >
                            Trigger
                        </Button>
                    )}
                    {canManage && (
                        <Button
                            size='sm'
                            variant='ghost'
                            icon={<Pencil className='size-3.5' />}
                            onClick={onEdit}
                            aria-label={`Edit ${routine.name}`}
                        >
                            Edit
                        </Button>
                    )}
                    {canManage && (
                        <Button
                            size='sm'
                            variant='ghost'
                            onClick={onToggle}
                            aria-label={`${routine.enabled ? 'Disable' : 'Enable'} ${routine.name}`}
                        >
                            {routine.enabled ? 'Disable' : 'Enable'}
                        </Button>
                    )}
                    {canManage && (
                        <Button
                            size='sm'
                            variant='ghost'
                            icon={<Trash2 className='size-3.5' />}
                            onClick={onDelete}
                            aria-label={`Delete ${routine.name}`}
                        />
                    )}
                </div>
            </div>

            <dl className='mt-3 grid grid-cols-1 gap-x-4 gap-y-1.5 text-[13px] sm:grid-cols-2'>
                <div className='flex min-w-0 gap-2'>
                    <dt className='w-[74px] shrink-0 text-ink-3'>Issue</dt>
                    <dd className='min-w-0 text-ink [overflow-wrap:anywhere]'>{template.title}</dd>
                </div>
                <div className='flex min-w-0 gap-2'>
                    <dt className='w-[74px] shrink-0 text-ink-3'>Assignee</dt>
                    <dd className='min-w-0 truncate text-ink'>{routine.assignee ? `@${routine.assignee}` : 'None'}</dd>
                </div>
                <div className='flex min-w-0 gap-2'>
                    <dt className='w-[74px] shrink-0 text-ink-3'>Last run</dt>
                    <dd className='min-w-0 truncate text-ink' title={routine.lastRunAt ?? undefined}>
                        {routine.lastRunAt ? relativeTime(routine.lastRunAt) : 'Never'}
                    </dd>
                </div>
                <div className='flex min-w-0 gap-2'>
                    <dt className='w-[74px] shrink-0 text-ink-3'>Priority</dt>
                    <dd className='min-w-0 text-ink'>{PRIORITIES[template.priority] ?? template.priority}</dd>
                </div>
            </dl>
            {template.labels.length > 0 && (
                <div className='mt-2 flex flex-wrap items-center gap-1.5 text-[13px]'>
                    <span className='text-ink-3'>Labels</span>
                    {template.labels.map((label) => (
                        <Badge key={label} tone='idle'>
                            {label}
                        </Badge>
                    ))}
                </div>
            )}

            <details className='mt-3 rounded-xl border border-line bg-bg'>
                <summary className='cursor-pointer px-3 py-2 text-[13px] font-medium text-ink-2 select-none'>
                    Webhook &amp; signature
                </summary>
                <div className='space-y-2 border-t border-line px-3 py-3'>
                    <p className='text-xs text-ink-3'>
                        Send <code className='font-mono'>POST</code> with{' '}
                        <code className='font-mono'>
                            X-Akoso-Signature: sha256=&lt;HMAC-SHA256 hex of the raw body&gt;
                        </code>{' '}
                        signed with this secret. Payload fields fill{' '}
                        <code className='font-mono'>{'{{payload.x}}'}</code>.
                    </p>
                    <div className='min-w-0'>
                        <p className='mb-1 text-xs text-ink-3'>Endpoint</p>
                        <CopyField value={endpoint} label='Webhook endpoint' />
                    </div>
                    <div className='min-w-0'>
                        <p className='mb-1 text-xs text-ink-3'>Signing secret</p>
                        <CopyField value={routine.webhookSecret} label='Webhook secret' />
                    </div>
                </div>
            </details>
        </li>
    );
}

export function RoutinesPage() {
    const projects = useProjects();
    const [project, setProject] = useState('');
    const [creating, setCreating] = useState(false);
    const [editing, setEditing] = useState<Routine | null>(null);
    const query = useRoutines(project || undefined);
    const update = useUpdateRoutine();
    const remove = useDeleteRoutine();
    const trigger = useTriggerRoutine();
    const projectNames = useMemo(() => {
        const names = new Set<string>();
        for (const item of projects.data ?? []) names.add(item.name);
        for (const routine of query.data ?? []) names.add(routine.project);
        return [...names];
    }, [projects.data, query.data]);
    const access = useProjectPermissionsMap(projectNames);
    const routines = query.data ?? [];
    const visibleProjects = useMemo(() => (projects.data ?? []).map((item) => item.name), [projects.data]);

    const onDelete = (routine: Routine) => {
        if (!window.confirm(`Delete routine "${routine.name}"? The webhook secret will stop working.`)) return;
        remove.mutate({ project: routine.project, id: routine.id });
    };

    return (
        <div className='mx-auto w-full max-w-4xl px-4 py-6 md:px-6 md:py-8'>
            <header className='mb-5 flex flex-wrap items-start gap-3'>
                <div className='min-w-0 flex-1'>
                    <h1 className='text-[26px] font-semibold tracking-[-0.02em] text-ink'>Routines</h1>
                    <p className='mt-1 text-sm text-ink-2'>
                        Cron schedules and signed webhooks that open issues from a template and wake their agent.
                    </p>
                </div>
                <Button
                    variant='primary'
                    icon={<Plus className='size-4' />}
                    onClick={() => setCreating(true)}
                    disabled={!visibleProjects.length}
                >
                    New routine
                </Button>
            </header>

            <div className='mb-5 max-w-xs'>
                <Field label='Project'>
                    <Select value={project} onChange={setProject} aria-label='Filter by project' className='h-9'>
                        <option value=''>All projects</option>
                        {visibleProjects.map((name) => (
                            <option key={name} value={name}>
                                {name}
                            </option>
                        ))}
                    </Select>
                </Field>
            </div>

            {(query.isLoading || access.loading) && <Skeleton className='h-40' />}
            {query.error && (
                <p className='rounded-2xl border border-line bg-surface px-5 py-4 text-sm text-bad'>
                    Could not load routines: {query.error.message}
                </p>
            )}
            {!query.isLoading && !query.error && routines.length === 0 && (
                <Empty icon={<Repeat className='size-7' />} title='No routines yet'>
                    Create one with the New routine button, or run{' '}
                    <code className='font-mono'>akoso routine new "Name" --cron "0 9 * * *" -p PROJECT</code>.
                </Empty>
            )}
            {routines.length > 0 && (
                <ul className='space-y-3'>
                    {routines.map((routine) => {
                        const canManage = access.can(routine.project, 'edit_issue');
                        const isTriggering =
                            trigger.isPending &&
                            trigger.variables?.project === routine.project &&
                            trigger.variables?.id === routine.id;
                        return (
                            <RoutineCard
                                key={routine.id}
                                routine={routine}
                                canManage={canManage}
                                busy={isTriggering}
                                onEdit={() => setEditing(routine)}
                                onDelete={() => onDelete(routine)}
                                onToggle={() =>
                                    update.mutate({
                                        project: routine.project,
                                        id: routine.id,
                                        patch: { enabled: !routine.enabled },
                                    })
                                }
                                onTrigger={() => trigger.mutate({ project: routine.project, id: routine.id })}
                            />
                        );
                    })}
                </ul>
            )}

            {creating && (
                <RoutineDialog
                    key='new-routine'
                    open={creating}
                    onOpenChange={setCreating}
                    routine={null}
                    projects={visibleProjects}
                    defaultProject={project || undefined}
                />
            )}
            {editing && (
                <RoutineDialog
                    key={`edit-routine-${editing.id}`}
                    open={editing !== null}
                    onOpenChange={(open) => {
                        if (!open) setEditing(null);
                    }}
                    routine={editing}
                    projects={visibleProjects}
                />
            )}
        </div>
    );
}
