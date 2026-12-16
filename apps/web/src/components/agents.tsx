/** Project Agents tab: the named team from `.akoso/agents/*.md`, with pause/resume, reassign and terminate controls. */

import { ArrowRightLeft, Bot, Pause, Play, SquareX } from 'lucide-react';
import { useState } from 'react';
import { useAgents, useProjectPermissions, useReassignAgent, useSetAgentPaused, useTerminateAgent } from '@/lib/hooks';
import type { Agent } from '@/lib/types';
import { Badge, Button, Dialog, Empty, Field, Select, Skeleton, type Tone } from './ui';

function roleTone(role: string): Tone {
    if (role === 'builder') return 'live';
    if (role === 'verifier') return 'merge';
    if (role === 'researcher') return 'done';
    if (role === 'lead') return 'merge';
    return 'idle';
}

function sourceLabel(agent: Agent): string {
    return agent.source === 'file'
        ? `.akoso/agents/${agent.name}.md`
        : `config.json (no .akoso/agents/${agent.name}.md)`;
}

function AgentCard({
    agent,
    canManage,
    busy,
    onToggle,
    onReassign,
    onTerminate,
}: {
    agent: Agent;
    canManage: boolean;
    busy: boolean;
    onToggle: () => void;
    onReassign: () => void;
    onTerminate: () => void;
}) {
    return (
        <li className='px-4 py-4 sm:px-5'>
            <div className='flex flex-wrap items-center gap-2'>
                <Bot className='size-4 shrink-0 text-ink-3' />
                <h3 className='min-w-0 truncate font-mono text-sm font-semibold text-ink'>{agent.name}</h3>
                <Badge tone={roleTone(agent.role)}>{agent.role}</Badge>
                {agent.paused && <Badge tone='wait'>paused</Badge>}
                {canManage && (
                    <div className='ml-auto flex flex-wrap items-center justify-end gap-1.5'>
                        <Button
                            size='sm'
                            variant='ghost'
                            busy={busy}
                            icon={agent.paused ? <Play className='size-3.5' /> : <Pause className='size-3.5' />}
                            onClick={onToggle}
                        >
                            {agent.paused ? 'Resume' : 'Pause'}
                        </Button>
                        <Button
                            size='sm'
                            variant='ghost'
                            icon={<ArrowRightLeft className='size-3.5' />}
                            onClick={onReassign}
                            disabled={busy}
                        >
                            Reassign
                        </Button>
                        <Button
                            size='sm'
                            variant='danger'
                            icon={<SquareX className='size-3.5' />}
                            onClick={onTerminate}
                            disabled={busy}
                        >
                            Terminate
                        </Button>
                    </div>
                )}
            </div>
            <dl className='mt-3 grid grid-cols-1 gap-x-4 gap-y-1.5 text-[13px] sm:grid-cols-2'>
                <div className='flex min-w-0 gap-2'>
                    <dt className='shrink-0 text-ink-3'>Runner</dt>
                    <dd className='min-w-0 truncate text-ink'>
                        {agent.runner}
                        {agent.model ? ` · ${agent.model}` : ' · default model'}
                    </dd>
                </div>
                <div className='flex min-w-0 gap-2'>
                    <dt className='shrink-0 text-ink-3'>Timeout</dt>
                    <dd className='text-ink'>{agent.timeoutMin} min</dd>
                </div>
                <div className='flex min-w-0 gap-2'>
                    <dt className='shrink-0 text-ink-3'>Manager</dt>
                    <dd className='min-w-0 truncate text-ink'>{agent.manager || 'None'}</dd>
                </div>
                <div className='flex min-w-0 gap-2'>
                    <dt className='shrink-0 text-ink-3'>Heartbeat</dt>
                    <dd className='text-ink'>{agent.heartbeatMin > 0 ? `Every ${agent.heartbeatMin} min` : 'Off'}</dd>
                </div>
                <div className='flex min-w-0 gap-2'>
                    <dt className='shrink-0 text-ink-3'>Wake on</dt>
                    <dd className='min-w-0 truncate text-ink'>
                        {agent.wakeTriggers.length ? agent.wakeTriggers.join(', ') : 'None'}
                    </dd>
                </div>
                <div className='flex min-w-0 gap-2'>
                    <dt className='shrink-0 text-ink-3'>Last wake</dt>
                    <dd className='min-w-0 truncate text-ink'>{agent.lastWakeAt ?? 'Never'}</dd>
                </div>
                <div className='flex min-w-0 gap-2'>
                    <dt className='shrink-0 text-ink-3'>MCP</dt>
                    <dd className='min-w-0 truncate text-ink'>
                        {Object.keys(agent.mcp ?? {}).length ? Object.keys(agent.mcp).join(', ') : 'None'}
                    </dd>
                </div>
                <div className='flex min-w-0 gap-2'>
                    <dt className='shrink-0 text-ink-3'>Source</dt>
                    <dd className='min-w-0 truncate font-mono text-xs text-ink-2'>{sourceLabel(agent)}</dd>
                </div>
            </dl>
            <div className='mt-2 flex flex-wrap items-center gap-1.5 text-[13px]'>
                <span className='text-ink-3'>Skills</span>
                {agent.skills.length ? (
                    agent.skills.map((skill) => (
                        <Badge key={skill} tone='idle'>
                            {skill}
                        </Badge>
                    ))
                ) : (
                    <span className='text-ink-3'>None</span>
                )}
            </div>
            <details className='mt-3 rounded-xl border border-line bg-bg'>
                <summary className='cursor-pointer px-3 py-2 text-[13px] font-medium text-ink-2 select-none'>
                    Instructions
                </summary>
                <div className='border-t border-line px-3 py-2.5 text-[13px] text-ink-2 [overflow-wrap:anywhere] whitespace-pre-wrap'>
                    {agent.instructions.trim() || 'No instructions in this agent file.'}
                </div>
            </details>
        </li>
    );
}

export function AgentsTab({ project }: { project: string }) {
    const query = useAgents(project);
    const access = useProjectPermissions(project);
    const pause = useSetAgentPaused(project);
    const reassign = useReassignAgent(project);
    const terminate = useTerminateAgent(project);
    const agents = query.data ?? [];
    const canManage = access.can('settings');
    const [reassigning, setReassigning] = useState<Agent | null>(null);
    const [terminating, setTerminating] = useState<Agent | null>(null);
    const [target, setTarget] = useState('');
    const targets = reassigning ? agents.filter((agent) => agent.name !== reassigning.name) : [];

    function openReassign(agent: Agent) {
        const others = agents.filter((item) => item.name !== agent.name);
        setTarget(others[0]?.name ?? '');
        setReassigning(agent);
    }

    if (query.isLoading || access.loading) return <Skeleton className='h-40' />;
    if (query.error) {
        return (
            <p className='rounded-2xl border border-line bg-surface px-5 py-4 text-sm text-bad'>
                {query.error.message}
            </p>
        );
    }

    return (
        <div className='space-y-5'>
            <section className='rounded-2xl border border-line bg-surface p-5'>
                <div className='flex flex-wrap items-center gap-2'>
                    <h2 className='text-[15px] font-semibold text-ink'>Team</h2>
                    <span className='tnum text-[13px] text-ink-3'>{agents.length}</span>
                </div>
                <p className='mt-1 text-sm text-ink-3'>
                    Agents live in <code className='font-mono text-xs'>.akoso/agents/&lt;name&gt;.md</code>. Their
                    instructions are added to every prompt for that agent. Add{' '}
                    <code className='font-mono text-xs'>heartbeat: N</code> (minutes) and/or{' '}
                    <code className='font-mono text-xs'>wake_on: [assigned, commented, approved]</code> to let the
                    scheduler wake them. Paused agents are skipped by the scheduler and marked in the picker.
                </p>
            </section>

            {agents.length === 0 ? (
                <Empty icon={<Bot className='size-7' />} title='No agents yet'>
                    Add a markdown file under <code className='font-mono'>.akoso/agents/</code> or run{' '}
                    <code className='font-mono'>akoso init</code> to write the default team.
                </Empty>
            ) : (
                <ul className='divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface'>
                    {agents.map((agent) => (
                        <AgentCard
                            key={agent.name}
                            agent={agent}
                            canManage={canManage}
                            busy={
                                (pause.isPending && pause.variables?.name === agent.name) ||
                                (reassign.isPending && reassign.variables?.name === agent.name) ||
                                (terminate.isPending && terminate.variables === agent.name)
                            }
                            onToggle={() => pause.mutate({ name: agent.name, paused: !agent.paused })}
                            onReassign={() => openReassign(agent)}
                            onTerminate={() => setTerminating(agent)}
                        />
                    ))}
                </ul>
            )}

            <Dialog
                open={reassigning !== null}
                onOpenChange={(open) => !open && setReassigning(null)}
                title={reassigning ? `Reassign ${reassigning.name}` : 'Reassign agent'}
                description={
                    reassigning ? `Move every open issue assigned to ${reassigning.name} to another agent.` : undefined
                }
                footer={
                    <>
                        <Button variant='ghost' onClick={() => setReassigning(null)}>
                            Cancel
                        </Button>
                        <Button
                            variant='primary'
                            busy={reassign.isPending}
                            disabled={!reassigning || !target}
                            onClick={() => {
                                if (!reassigning || !target) return;
                                reassign.mutate(
                                    { name: reassigning.name, to: target },
                                    { onSuccess: () => setReassigning(null) }
                                );
                            }}
                        >
                            Reassign issues
                        </Button>
                    </>
                }
            >
                {reassigning && (
                    <Field label='Move open issues to'>
                        <Select
                            value={target}
                            onChange={setTarget}
                            aria-label='Target agent'
                            disabled={!targets.length}
                        >
                            {targets.length === 0 && <option value=''>No other agents</option>}
                            {targets.map((agent) => (
                                <option key={agent.name} value={agent.name}>
                                    {agent.name} · {agent.role}
                                    {agent.paused ? ' (paused)' : ''}
                                </option>
                            ))}
                        </Select>
                    </Field>
                )}
                {reassigning && targets.length === 0 && (
                    <p className='mt-2 text-sm text-ink-3'>Add another named agent before reassigning.</p>
                )}
            </Dialog>

            <Dialog
                open={terminating !== null}
                onOpenChange={(open) => !open && setTerminating(null)}
                title={terminating ? `Terminate ${terminating.name}` : 'Terminate agent'}
                description={terminating ? `Stop ${terminating.name}'s live runs and mark it paused?` : undefined}
                footer={
                    <>
                        <Button variant='ghost' onClick={() => setTerminating(null)}>
                            Cancel
                        </Button>
                        <Button
                            variant='danger'
                            busy={terminate.isPending}
                            onClick={() => {
                                if (!terminating) return;
                                terminate.mutate(terminating.name, { onSuccess: () => setTerminating(null) });
                            }}
                        >
                            Terminate agent
                        </Button>
                    </>
                }
            >
                <p className='text-sm text-ink-2'>
                    Live task and heartbeat runs are stopped, their issue locks are released and interrupted issues
                    return to To do. The agent is marked paused so the scheduler will not start new work for it.
                </p>
            </Dialog>
        </div>
    );
}
