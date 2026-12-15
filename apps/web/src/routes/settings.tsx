import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button, Field, Input, Select, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { useProjects } from '@/lib/hooks';
import { toast } from '@/lib/toast';
import type { Settings } from '@/lib/types';

const ROLES = ['builder', 'verifier', 'researcher'] as const;

/** With `project`, the page shows that project only, without its own header and picker (inside a project page). */
export function SettingsPage({ project: fixed }: { project?: string } = {}) {
    const projects = useProjects();
    const names = (projects.data ?? []).map((p) => p.name);
    const [project, setProject] = useState('');
    const active = fixed || project || names[0] || '';
    const query = useQuery({
        queryKey: ['settings', active],
        queryFn: () => api.settings(active),
        enabled: Boolean(active),
    });
    const client = useQueryClient();
    const save = useMutation({
        mutationFn: (patch: Partial<Settings>) => api.updateSettings(active, patch),
        onSuccess: (data) => {
            toast('Settings saved');
            client.setQueryData(['settings', active], data);
        },
        onError: (error) => toast(error.message, true),
    });

    if (!active) {
        return (
            <div className='mx-auto w-full max-w-3xl px-4 py-6 md:px-6 md:py-8'>
                <p className='text-sm text-ink-3'>Register a project first.</p>
            </div>
        );
    }
    return (
        <div className='mx-auto w-full max-w-3xl px-4 py-6 md:px-6 md:py-8'>
            {!fixed && (
                <header className='mb-6 flex flex-wrap items-center gap-3'>
                    <h1 className='text-[26px] font-semibold tracking-[-0.02em] text-ink'>Settings</h1>
                    <div className='ml-auto w-56'>
                        <Select value={active} onChange={setProject} aria-label='Project'>
                            {names.map((name) => (
                                <option key={name} value={name}>
                                    {name}
                                </option>
                            ))}
                        </Select>
                    </div>
                </header>
            )}
            {query.isLoading && <Skeleton className='h-64' />}
            {query.data && (
                <SettingsForm settings={query.data} onSave={(p) => save.mutate(p)} saving={save.isPending} />
            )}
        </div>
    );
}

function SettingsForm({
    settings,
    onSave,
    saving,
}: {
    settings: Settings;
    onSave: (patch: Partial<Settings>) => void;
    saving: boolean;
}) {
    const [agents, setAgents] = useState(() => structuredClone(settings.agents));
    const [autopilot, setAutopilot] = useState(settings.limits.autopilot);
    const [fallbacks, setFallbacks] = useState(() =>
        settings.fallbacks.map((f, i) => ({ id: i, runner: f.runner, model: f.model }))
    );
    return (
        <div className='space-y-5'>
            <section className='rounded-2xl border border-line bg-surface p-5'>
                <h2 className='mb-3 text-[15px] font-semibold text-ink'>Agents</h2>
                <div className='space-y-4'>
                    {ROLES.map((role) => {
                        const agent = agents[role] ?? { runner: 'claude', model: '', timeout_min: 45 };
                        return (
                            <div key={role} className='grid grid-cols-[110px_1fr_1fr] items-end gap-3'>
                                <span className='pb-2 text-[13px] font-medium text-ink-2'>{role}</span>
                                <Field label='Runner'>
                                    <Select
                                        value={agent.runner}
                                        onChange={(runner) => setAgents({ ...agents, [role]: { ...agent, runner } })}
                                        aria-label={`${role} runner`}
                                    >
                                        {settings.runners.map((r) => (
                                            <option key={r} value={r}>
                                                {r}
                                            </option>
                                        ))}
                                    </Select>
                                </Field>
                                <Field label='Model'>
                                    <Input
                                        value={agent.model}
                                        onChange={(e) =>
                                            setAgents({ ...agents, [role]: { ...agent, model: e.target.value } })
                                        }
                                        placeholder='default'
                                        aria-label={`${role} model`}
                                    />
                                </Field>
                            </div>
                        );
                    })}
                </div>
            </section>

            <section className='rounded-2xl border border-line bg-surface p-5'>
                <label className='flex items-center gap-3'>
                    <input
                        type='checkbox'
                        checked={autopilot}
                        onChange={(e) => setAutopilot(e.target.checked)}
                        className='size-4'
                    />
                    <span>
                        <span className='block text-[15px] font-medium text-ink'>Autopilot</span>
                        <span className='block text-sm text-ink-3'>
                            Let the supervisor keep scheduling this project.
                        </span>
                    </span>
                </label>
            </section>

            <section className='rounded-2xl border border-line bg-surface p-5'>
                <h2 className='mb-1 text-[15px] font-semibold text-ink'>Fallbacks</h2>
                <p className='mb-3 text-sm text-ink-3'>Models to rotate to on quota or rate-limit errors, in order.</p>
                <div className='space-y-2'>
                    {fallbacks.map((fallback, index) => (
                        <div key={fallback.id} className='flex gap-2'>
                            <Input
                                value={fallback.runner}
                                onChange={(e) =>
                                    setFallbacks(
                                        fallbacks.map((f) =>
                                            f.id === fallback.id ? { ...f, runner: e.target.value } : f
                                        )
                                    )
                                }
                                placeholder='runner'
                                aria-label={`Fallback ${index + 1} runner`}
                            />
                            <Input
                                value={fallback.model}
                                onChange={(e) =>
                                    setFallbacks(
                                        fallbacks.map((f) =>
                                            f.id === fallback.id ? { ...f, model: e.target.value } : f
                                        )
                                    )
                                }
                                placeholder='model'
                                aria-label={`Fallback ${index + 1} model`}
                            />
                            <Button
                                size='sm'
                                variant='danger'
                                onClick={() => setFallbacks(fallbacks.filter((f) => f.id !== fallback.id))}
                            >
                                Remove
                            </Button>
                        </div>
                    ))}
                    <Button
                        size='sm'
                        onClick={() =>
                            setFallbacks([
                                ...fallbacks,
                                { id: Date.now(), runner: settings.runners[0] ?? '', model: '' },
                            ])
                        }
                    >
                        Add fallback
                    </Button>
                </div>
            </section>

            <div className='flex justify-end'>
                <Button
                    variant='primary'
                    busy={saving}
                    onClick={() =>
                        onSave({
                            agents,
                            limits: { autopilot, auto_merge: settings.limits.auto_merge },
                            fallbacks: fallbacks.map(({ runner, model }) => ({ runner, model })),
                        })
                    }
                >
                    Save settings
                </Button>
            </div>
        </div>
    );
}
