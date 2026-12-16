/** Goals page: the mission → project goals tree with issue progress, status and owner. */

import { Link } from '@tanstack/react-router';
import { CheckCheck, ChevronDown, ChevronRight, Plus, Sparkles, Target } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Badge, Button, Dialog, Empty, Field, Input, Select, Skeleton, Textarea } from '@/components/ui';
import { draftCountForGoal, GOAL_STATUS_LABEL, GOAL_STATUS_TONE, goalProjectNames, progressLabel } from '@/lib/goals';
import {
    useApprovePlan,
    useCreateGoal,
    useGoals,
    useIssues,
    useMe,
    usePlanGoal,
    useProjectPermissionsMap,
    useProjects,
    useUpdateGoal,
} from '@/lib/hooks';
import { isInstanceAdmin } from '@/lib/permissions';
import type { GoalNode, GoalStatus, Issue } from '@/lib/types';

const MISSION = '__mission__';

function NewGoalDialog({
    open,
    onOpenChange,
    hasMission,
    projectNames,
    nodes,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    hasMission: boolean;
    projectNames: string[];
    nodes: GoalNode[];
}) {
    const create = useCreateGoal();
    const [title, setTitle] = useState('');
    const [body, setBody] = useState('');
    const [project, setProject] = useState(hasMission ? (projectNames[0] ?? '') : MISSION);
    const [parentId, setParentId] = useState('');
    const [status, setStatus] = useState<GoalStatus>('active');
    const [owner, setOwner] = useState('');

    const parentOptions = useMemo(() => {
        if (project === MISSION) return [];
        const out: { id: number; label: string }[] = [];
        const visit = (node: GoalNode, depth: number) => {
            if (node.project === null || node.project === project) {
                out.push({ id: node.id, label: `${'— '.repeat(depth)}#${node.id} ${node.title}` });
            }
            for (const child of node.children) visit(child, depth + 1);
        };
        for (const node of nodes) visit(node, 0);
        return out;
    }, [nodes, project]);

    const reset = () => {
        setTitle('');
        setBody('');
        setOwner('');
        setParentId('');
        setStatus('active');
    };

    const submit = () => {
        if (!title.trim()) return;
        if (project !== MISSION && !project) return;
        create.mutate(
            {
                title: title.trim(),
                body: body.trim() || undefined,
                project: project === MISSION ? null : project,
                parentId: parentId ? Number(parentId) : undefined,
                status,
                ownerAgent: owner.trim() || null,
            },
            {
                onSuccess: () => {
                    reset();
                    onOpenChange(false);
                },
            }
        );
    };

    return (
        <Dialog
            open={open}
            onOpenChange={onOpenChange}
            title='New goal'
            footer={
                <>
                    <Button variant='ghost' onClick={() => onOpenChange(false)}>
                        Cancel
                    </Button>
                    <Button
                        variant='primary'
                        busy={create.isPending}
                        disabled={!title.trim() || (project !== MISSION && !project)}
                        onClick={submit}
                    >
                        Create goal
                    </Button>
                </>
            }
        >
            <form
                className='space-y-4'
                onSubmit={(e) => {
                    e.preventDefault();
                    submit();
                }}
            >
                <Field label='Title'>
                    <Input
                        autoFocus
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        placeholder='What outcome does this serve?'
                    />
                </Field>
                <Field label='Why it matters' hint='Markdown. Included in briefs as the goal body snippet.'>
                    <Textarea rows={4} value={body} onChange={(e) => setBody(e.target.value)} />
                </Field>
                <div className='grid gap-3 sm:grid-cols-2'>
                    <Field label='Scope'>
                        <Select
                            value={project}
                            onChange={(value) => {
                                setProject(value);
                                setParentId('');
                            }}
                            aria-label='Scope'
                        >
                            {!hasMission && <option value={MISSION}>Mission (project-less)</option>}
                            {projectNames.map((name) => (
                                <option key={name} value={name}>
                                    {name}
                                </option>
                            ))}
                        </Select>
                    </Field>
                    <Field label='Status'>
                        <Select
                            value={status}
                            onChange={(value) => setStatus(value as GoalStatus)}
                            aria-label='Goal status'
                        >
                            {(Object.keys(GOAL_STATUS_LABEL) as GoalStatus[]).map((s) => (
                                <option key={s} value={s}>
                                    {GOAL_STATUS_LABEL[s]}
                                </option>
                            ))}
                        </Select>
                    </Field>
                    <Field label='Owner agent' hint='Optional agent name'>
                        <Input value={owner} onChange={(e) => setOwner(e.target.value)} placeholder='builder' />
                    </Field>
                    <Field label='Parent goal' hint='Defaults to the mission for project goals'>
                        <Select value={parentId} onChange={setParentId} aria-label='Parent goal'>
                            <option value=''>Top level / mission</option>
                            {parentOptions.map((option) => (
                                <option key={option.id} value={String(option.id)}>
                                    {option.label}
                                </option>
                            ))}
                        </Select>
                    </Field>
                </div>
                <button type='submit' hidden />
            </form>
        </Dialog>
    );
}

function GoalBranch({
    node,
    depth,
    collapsed,
    toggle,
    canEdit,
    canPlan,
    onStatus,
    onPlan,
    onApprove,
    planIssues,
    planningId,
    approvingId,
}: {
    node: GoalNode;
    depth: number;
    collapsed: Set<number>;
    toggle: (id: number) => void;
    canEdit: (node: GoalNode) => boolean;
    canPlan: (node: GoalNode) => boolean;
    onStatus: (id: number, status: GoalStatus) => void;
    onPlan: (node: GoalNode) => void;
    onApprove: (node: GoalNode) => void;
    planIssues: Issue[];
    planningId: number | null;
    approvingId: number | null;
}) {
    const isCollapsed = collapsed.has(node.id);
    const hasChildren = node.children.length > 0;
    const tone = GOAL_STATUS_TONE[node.status];
    const editable = canEdit(node);
    const planAllowed = canPlan(node);
    const draftCount = draftCountForGoal(planIssues, node.id);
    return (
        <li className='min-w-0'>
            <div className='rounded-2xl border border-line bg-surface p-3.5 sm:p-4'>
                <div className='flex min-w-0 flex-wrap items-center gap-2'>
                    {hasChildren ? (
                        <button
                            type='button'
                            aria-label={isCollapsed ? `Expand ${node.title}` : `Collapse ${node.title}`}
                            aria-expanded={!isCollapsed}
                            onClick={() => toggle(node.id)}
                            className='inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-ink-3 hover:bg-sunken hover:text-ink'
                        >
                            {isCollapsed ? <ChevronRight className='size-4' /> : <ChevronDown className='size-4' />}
                        </button>
                    ) : (
                        <span className='inline-flex size-7 shrink-0 items-center justify-center text-ink-3'>
                            <Target className='size-3.5' />
                        </span>
                    )}
                    <span className='font-mono text-xs text-ink-3'>#{node.id}</span>
                    <h3 className='min-w-0 text-[15px] font-semibold text-ink [overflow-wrap:anywhere]'>
                        {node.title}
                    </h3>
                    <Badge tone={tone}>{GOAL_STATUS_LABEL[node.status]}</Badge>
                    <Badge>{node.project === null ? 'mission' : node.project}</Badge>
                    {node.ownerAgent && <Badge tone='live'>@{node.ownerAgent}</Badge>}
                    {node.project !== null && (
                        <Link
                            to='/'
                            search={{ project: node.project }}
                            className='ml-auto text-xs font-medium text-accent hover:underline'
                        >
                            Board →
                        </Link>
                    )}
                </div>
                {node.body.trim() && (
                    <p className='mt-2 line-clamp-2 pl-9 text-[13px] text-ink-2 [overflow-wrap:anywhere]'>
                        {node.body.trim()}
                    </p>
                )}
                <div className='mt-3 flex flex-wrap items-center gap-3 pl-9'>
                    <div
                        className='h-1.5 min-w-[100px] flex-1 overflow-hidden rounded-full bg-sunken'
                        role='progressbar'
                        aria-label={`${node.title} progress`}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={node.progress.percent}
                    >
                        <div
                            className='h-full rounded-full bg-done transition-[width]'
                            style={{ width: `${node.progress.percent}%` }}
                        />
                    </div>
                    <span className='tnum shrink-0 text-xs text-ink-2'>{progressLabel(node.progress)}</span>
                    {editable && (
                        <Select
                            value={node.status}
                            onChange={(value) => onStatus(node.id, value as GoalStatus)}
                            aria-label={`Status for ${node.title}`}
                            className='h-8 w-auto text-xs'
                        >
                            {(Object.keys(GOAL_STATUS_LABEL) as GoalStatus[]).map((s) => (
                                <option key={s} value={s}>
                                    {GOAL_STATUS_LABEL[s]}
                                </option>
                            ))}
                        </Select>
                    )}
                </div>
                {(planAllowed || draftCount > 0) && (
                    <div className='mt-3 flex flex-wrap items-center gap-2 pl-9'>
                        {draftCount > 0 && (
                            <Badge tone='wait'>
                                {draftCount} draft{draftCount === 1 ? '' : 's'}
                            </Badge>
                        )}
                        {planAllowed && (
                            <Button
                                size='sm'
                                busy={planningId === node.id}
                                icon={<Sparkles className='size-3.5' />}
                                onClick={() => onPlan(node)}
                            >
                                Plan with lead
                            </Button>
                        )}
                        {planAllowed && draftCount > 0 && (
                            <Button
                                size='sm'
                                variant='primary'
                                busy={approvingId === node.id}
                                icon={<CheckCheck className='size-3.5' />}
                                onClick={() => onApprove(node)}
                            >
                                Approve plan
                            </Button>
                        )}
                    </div>
                )}
            </div>
            {hasChildren && !isCollapsed && (
                <ul
                    className={
                        depth < 6 ? 'mt-2 ml-3 space-y-2 border-l border-line pl-2 sm:ml-6 sm:pl-4' : 'mt-2 space-y-2'
                    }
                >
                    {node.children.map((child) => (
                        <GoalBranch
                            key={child.id}
                            node={child}
                            depth={depth + 1}
                            collapsed={collapsed}
                            toggle={toggle}
                            canEdit={canEdit}
                            canPlan={canPlan}
                            onStatus={onStatus}
                            onPlan={onPlan}
                            onApprove={onApprove}
                            planIssues={planIssues}
                            planningId={planningId}
                            approvingId={approvingId}
                        />
                    ))}
                </ul>
            )}
        </li>
    );
}

function PlanGoalDialog({
    goal,
    projects,
    busy,
    onOpenChange,
    onConfirm,
}: {
    goal: GoalNode | null;
    projects: string[];
    busy: boolean;
    onOpenChange: (open: boolean) => void;
    onConfirm: (project: string) => void;
}) {
    const [project, setProject] = useState(projects[0] ?? '');
    return (
        <Dialog
            open={goal !== null}
            onOpenChange={onOpenChange}
            title={goal ? `Plan goal #${goal.id} with the lead` : 'Plan with the lead'}
            description='The mission spans several projects. Choose which project the lead should plan in.'
            footer={
                <>
                    <Button variant='ghost' onClick={() => onOpenChange(false)}>
                        Cancel
                    </Button>
                    <Button
                        variant='primary'
                        busy={busy}
                        disabled={!project}
                        icon={<Sparkles className='size-3.5' />}
                        onClick={() => project && onConfirm(project)}
                    >
                        Plan with lead
                    </Button>
                </>
            }
        >
            <Field label='Project'>
                <Select value={project} onChange={setProject} aria-label='Plan project'>
                    {projects.map((name) => (
                        <option key={name} value={name}>
                            {name}
                        </option>
                    ))}
                </Select>
            </Field>
        </Dialog>
    );
}

export function GoalsPage() {
    const goals = useGoals();
    const projects = useProjects();
    const me = useMe();
    const issues = useIssues();
    const update = useUpdateGoal();
    const planGoal = usePlanGoal();
    const approvePlan = useApprovePlan();
    const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
    const [creating, setCreating] = useState(false);
    const [planningId, setPlanningId] = useState<number | null>(null);
    const [approvingId, setApprovingId] = useState<number | null>(null);
    const [missionTarget, setMissionTarget] = useState<GoalNode | null>(null);
    const nodes = goals.data ?? [];
    const projectNames = useMemo(() => {
        const names = new Set<string>(goalProjectNames(nodes));
        for (const project of projects.data ?? []) names.add(project.name);
        return [...names];
    }, [nodes, projects.data]);
    const access = useProjectPermissionsMap(projectNames);
    const admin = isInstanceAdmin(me.data);
    const hasMission = useMemo(() => nodes.some((node) => node.project === null), [nodes]);

    const toggle = (id: number) => {
        setCollapsed((current) => {
            const next = new Set(current);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };
    const canEdit = (node: GoalNode) => (node.project === null ? admin : access.can(node.project, 'edit_issue'));
    const canPlan = (node: GoalNode) =>
        node.project === null ? admin : access.can(node.project, 'edit_issue') && access.can(node.project, 'run');
    const onStatus = (id: number, status: GoalStatus) => update.mutate({ id, patch: { status } });
    const runPlan = (node: GoalNode, project?: string) => {
        setPlanningId(node.id);
        planGoal.mutate(
            { id: node.id, project },
            {
                onSuccess: () => setMissionTarget(null),
                onSettled: () => setPlanningId(null),
            }
        );
    };
    const onPlan = (node: GoalNode) => {
        if (node.project === null && projectNames.length > 1) {
            setMissionTarget(node);
            return;
        }
        runPlan(node, node.project === null ? projectNames[0] : undefined);
    };
    const onApprove = (node: GoalNode) => {
        setApprovingId(node.id);
        approvePlan.mutate(node.id, { onSettled: () => setApprovingId(null) });
    };

    return (
        <div className='mx-auto w-full max-w-4xl px-4 py-6 md:px-6 md:py-8'>
            <header className='mb-6 flex flex-wrap items-start gap-3'>
                <div className='min-w-0 flex-1'>
                    <h1 className='text-[26px] font-semibold tracking-[-0.02em] text-ink'>Goals</h1>
                    <p className='mt-1 text-sm text-ink-2'>
                        The mission and project goals, with progress from linked issues (done / total).
                    </p>
                </div>
                <Button
                    variant='primary'
                    icon={<Plus className='size-4' />}
                    onClick={() => setCreating(true)}
                    disabled={hasMission && !projectNames.length}
                >
                    New goal
                </Button>
            </header>

            {goals.isLoading && <Skeleton className='h-40' />}
            {goals.error && (
                <p className='rounded-2xl border border-line bg-surface px-5 py-4 text-sm text-bad'>
                    Could not load goals: {goals.error.message}
                </p>
            )}
            {goals.data && nodes.length === 0 && (
                <Empty icon={<Target className='size-7' />} title='No goals yet'>
                    Create the mission with the New goal button, or run{' '}
                    <code className='font-mono'>akoso goal new "Mission title"</code>.
                </Empty>
            )}
            {nodes.length > 0 && (
                <ul className='space-y-2'>
                    {nodes.map((node) => (
                        <GoalBranch
                            key={node.id}
                            node={node}
                            depth={0}
                            collapsed={collapsed}
                            toggle={toggle}
                            canEdit={canEdit}
                            canPlan={canPlan}
                            onStatus={onStatus}
                            onPlan={onPlan}
                            onApprove={onApprove}
                            planIssues={issues.data ?? []}
                            planningId={planningId}
                            approvingId={approvingId}
                        />
                    ))}
                </ul>
            )}

            <PlanGoalDialog
                key={missionTarget ? `plan-${missionTarget.id}` : 'plan-closed'}
                goal={missionTarget}
                projects={projectNames}
                busy={planningId === missionTarget?.id}
                onOpenChange={(open) => {
                    if (!open) setMissionTarget(null);
                }}
                onConfirm={(project) => {
                    if (missionTarget) runPlan(missionTarget, project);
                }}
            />
            <NewGoalDialog
                key={creating ? 'open' : 'closed'}
                open={creating}
                onOpenChange={setCreating}
                hasMission={hasMission}
                projectNames={projectNames}
                nodes={nodes}
            />
        </div>
    );
}
