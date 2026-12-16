import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import {
    Bot,
    ChevronLeft,
    ChevronRight,
    History,
    KeyRound,
    KeySquare,
    Lock,
    type LucideIcon,
    RotateCcw,
    Shuffle,
    UserPlus,
    UserRound,
    Users,
} from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { PasswordForm, ProfileForm } from '@/components/account';
import { CopyField } from '@/components/copy';
import { Badge, Button, cx, Dialog, Field, Input, Select, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import {
    keys,
    useConfigHistory,
    useMe,
    useProjectPermissions,
    useProjects,
    useRemoveSecret,
    useRollbackConfigHistory,
    useSecrets,
    useSetSecret,
} from '@/lib/hooks';
import { isInstanceAdmin } from '@/lib/permissions';
import { isValidSecretName } from '@/lib/secrets';
import { toast } from '@/lib/toast';
import type { ApiKeySummary, ConfigHistoryEntry, SecretMetadata, Settings, User } from '@/lib/types';

const ROLES = ['builder', 'verifier', 'researcher', 'lead'] as const;

function expiryLabel(iso: string): string {
    const date = new Date(iso);
    return Number.isNaN(date.getTime())
        ? iso
        : date.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

type Section = { id: string; label: string; icon: LucideIcon; hint: string };

export const ACCOUNT_SECTIONS: Section[] = [
    { id: 'profile', label: 'Profile', icon: UserRound, hint: 'Your name as other people see it.' },
    { id: 'password', label: 'Password', icon: KeyRound, hint: 'Changing it signs you out everywhere else.' },
];

/** Whole install; instance admins only. */
export const INSTANCE_SECTIONS: Section[] = [
    {
        id: 'users',
        label: 'Users',
        icon: Users,
        hint: 'Everyone who can sign in. Project roles are set in each project’s Members tab.',
    },
    { id: 'invites', label: 'Invites', icon: UserPlus, hint: 'Links that let someone create their account.' },
    { id: 'api-keys', label: 'API keys', icon: KeySquare, hint: 'For scripts and agents that call the Akoso API.' },
];

/** One project; its owners only. */
export const PROJECT_SECTIONS: Section[] = [
    {
        id: 'agents',
        label: 'Agents and autopilot',
        icon: Bot,
        hint: 'Which runner and model each role uses, and whether the supervisor keeps scheduling work.',
    },
    { id: 'fallbacks', label: 'Fallbacks', icon: Shuffle, hint: 'Models to rotate to on quota or rate-limit errors.' },
    { id: 'secrets', label: 'Secrets', icon: Lock, hint: 'Values agents can use without seeing them in config.' },
    { id: 'history', label: 'History', icon: History, hint: 'Every change to this project’s config, with rollback.' },
];

const LAST_PROJECT = 'akoso-settings-project';

/** Where a settings section lives. */
export function settingsPath(section?: string, project?: string): string {
    if (project) return `/settings/projects/${encodeURIComponent(project)}${section ? `/${section}` : ''}`;
    return section ? `/settings/${section}` : '/settings';
}

/**
 * Settings, grouped by what they apply to: you, the whole install, one project.
 * Each section has its own address. On phones /settings is the list and each
 * section opens full screen.
 */
export function SettingsPage() {
    const params = useParams({ strict: false }) as { section?: string; name?: string };
    const me = useMe();
    const admin = isInstanceAdmin(me.data);
    const projects = useProjects();
    const names = (projects.data ?? []).map((p) => p.name);

    const remembered = typeof localStorage === 'undefined' ? null : localStorage.getItem(LAST_PROJECT);
    const project =
        params.name ?? (remembered && names.includes(remembered) ? remembered : undefined) ?? names[0] ?? '';
    useEffect(() => {
        if (params.name) localStorage.setItem(LAST_PROJECT, params.name);
    }, [params.name]);

    const isIndex = !params.section && !params.name;
    const projectSection = params.name ? (params.section ?? 'agents') : undefined;
    const section = projectSection ?? params.section ?? 'profile';
    const all = [...ACCOUNT_SECTIONS, ...INSTANCE_SECTIONS, ...PROJECT_SECTIONS];
    const current = all.find((x) => x.id === section);

    return (
        <div className='mx-auto w-full max-w-5xl px-4 py-6 md:px-6 md:py-8'>
            <h1
                className={cx(
                    'mb-6 text-[26px] font-semibold tracking-[-0.02em] text-ink',
                    !isIndex && 'hidden md:block'
                )}
            >
                Settings
            </h1>
            <div className='md:grid md:grid-cols-[220px_minmax(0,1fr)] md:gap-10'>
                <nav
                    aria-label='Settings sections'
                    className={cx('space-y-6 md:sticky md:top-6 md:self-start', !isIndex && 'hidden md:block')}
                >
                    <NavGroup title='Account'>
                        {ACCOUNT_SECTIONS.map((x) => (
                            <NavItem
                                key={x.id}
                                section={x}
                                to={settingsPath(x.id)}
                                active={!params.name && section === x.id}
                                desktopOnly={isIndex}
                            />
                        ))}
                    </NavGroup>
                    {admin && (
                        <NavGroup title='Install'>
                            {INSTANCE_SECTIONS.map((x) => (
                                <NavItem
                                    key={x.id}
                                    section={x}
                                    to={settingsPath(x.id)}
                                    active={!params.name && section === x.id}
                                    desktopOnly={isIndex}
                                />
                            ))}
                        </NavGroup>
                    )}
                    <NavGroup
                        title='Project'
                        action={
                            names.length > 0 && <ProjectPicker names={names} value={project} section={projectSection} />
                        }
                    >
                        {names.length === 0 ? (
                            <p className='px-2.5 text-[13px] text-ink-3'>
                                No projects yet. Run <code className='font-mono text-xs'>akoso init</code> in a repo.
                            </p>
                        ) : (
                            PROJECT_SECTIONS.map((x) => (
                                <NavItem
                                    key={x.id}
                                    section={x}
                                    to={settingsPath(x.id, project)}
                                    active={Boolean(params.name) && section === x.id}
                                />
                            ))
                        )}
                    </NavGroup>
                </nav>

                <main className={cx('min-w-0', isIndex && 'hidden md:block')}>
                    <Link
                        to={SETTINGS_HOME}
                        className='mb-4 inline-flex items-center gap-1 text-sm text-ink-2 hover:text-ink md:hidden'
                    >
                        <ChevronLeft className='size-4' />
                        Settings
                    </Link>
                    {current ? (
                        <>
                            <header className='mb-5'>
                                {params.name && (
                                    <p className='mb-1 text-xs font-medium tracking-wide text-ink-3 uppercase'>
                                        {params.name}
                                    </p>
                                )}
                                <h2 className='text-[20px] font-semibold tracking-[-0.015em] text-ink'>
                                    {current.label}
                                </h2>
                                <p className='mt-1 text-sm text-ink-2'>{current.hint}</p>
                            </header>
                            {params.name ? (
                                <ProjectSection project={params.name} section={section} />
                            ) : INSTANCE_SECTIONS.some((x) => x.id === section) ? (
                                admin ? (
                                    <InstanceSection section={section} />
                                ) : (
                                    <Notice>Only instance admins can manage users, invites and API keys.</Notice>
                                )
                            ) : section === 'password' ? (
                                <Card>
                                    <PasswordForm bare />
                                </Card>
                            ) : (
                                <Card>
                                    <ProfileForm bare />
                                </Card>
                            )}
                        </>
                    ) : (
                        <Notice>There is no settings section called “{section}”.</Notice>
                    )}
                </main>
            </div>
        </div>
    );
}

/** Typed as plain strings, like the sidebar's links (these routes are not in the router's type). */
const SETTINGS_HOME: string = '/settings';

function NavGroup({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
    return (
        <div>
            <div className='mb-1.5 flex items-center gap-2 px-2.5'>
                <span className='text-xs font-medium text-ink-3'>{title}</span>
                {action && <div className='ml-auto min-w-0'>{action}</div>}
            </div>
            <div className='space-y-0.5 rounded-xl border border-line bg-surface p-1 md:border-0 md:bg-transparent md:p-0'>
                {children}
            </div>
        </div>
    );
}

function NavItem({
    section,
    to,
    active,
    desktopOnly = false,
}: {
    section: Section;
    to: string;
    active: boolean;
    /** On /settings nothing is open on phones, so only mark it on desktop. */
    desktopOnly?: boolean;
}) {
    const Icon = section.icon;
    return (
        <Link
            to={to}
            aria-current={active ? 'page' : undefined}
            className={cx(
                'flex h-10 items-center gap-2.5 rounded-lg px-2.5 text-sm md:h-9',
                active && !desktopOnly
                    ? 'bg-sunken font-medium text-ink md:bg-surface md:shadow-[0_1px_2px_oklch(0.2_0.02_260/0.08)]'
                    : active
                      ? 'text-ink-2 hover:bg-sunken hover:text-ink md:bg-surface md:font-medium md:text-ink md:shadow-[0_1px_2px_oklch(0.2_0.02_260/0.08)]'
                      : 'text-ink-2 hover:bg-sunken hover:text-ink'
            )}
        >
            <Icon className='size-4 shrink-0' />
            <span className='truncate'>{section.label}</span>
            <ChevronRight className='ml-auto size-4 text-ink-3 md:hidden' />
        </Link>
    );
}

function ProjectPicker({ names, value, section }: { names: string[]; value: string; section?: string }) {
    const navigate = useNavigate();
    return (
        <select
            value={value}
            onChange={(e) => void navigate({ to: settingsPath(section ?? 'agents', e.target.value) })}
            aria-label='Project'
            className='max-w-[140px] truncate rounded-md border border-line bg-surface py-0.5 pr-6 pl-2 text-xs text-ink'
        >
            {names.map((name) => (
                <option key={name} value={name}>
                    {name}
                </option>
            ))}
        </select>
    );
}

function Card({ children }: { children: ReactNode }) {
    return <section className='rounded-2xl border border-line bg-surface p-5'>{children}</section>;
}

function Notice({ children }: { children: ReactNode }) {
    return <p className='rounded-2xl border border-line bg-surface px-5 py-4 text-sm text-ink-2'>{children}</p>;
}

function ProjectSection({ project, section }: { project: string; section: string }) {
    const access = useProjectPermissions(project);
    const canSettings = access.can('settings');
    const query = useQuery({
        queryKey: ['settings', project],
        queryFn: () => api.settings(project),
        enabled: canSettings && (section === 'agents' || section === 'fallbacks'),
        retry: false,
    });
    const client = useQueryClient();
    const save = useMutation({
        mutationFn: (patch: Partial<Settings>) => api.updateSettings(project, patch),
        onSuccess: (data) => {
            toast('Settings saved');
            client.setQueryData(['settings', project], data);
        },
        onError: (error) => toast(error.message, true),
    });

    if (access.loading) return <Skeleton className='h-64' />;
    if (!canSettings) {
        return (
            <Notice>Only project owners can change project settings. Ask an owner if something needs changing.</Notice>
        );
    }
    if (section === 'secrets') return <SecretsPanel project={project} />;
    if (section === 'history') return <HistoryPanel project={project} canRollback={canSettings} />;
    if (query.isLoading) return <Skeleton className='h-64' />;
    if (query.error)
        return (
            <p className='rounded-2xl border border-line bg-surface px-5 py-4 text-sm text-bad'>
                {query.error.message}
            </p>
        );
    if (!query.data) return null;
    return (
        <SettingsForm
            part={section === 'fallbacks' ? 'fallbacks' : 'agents'}
            settings={query.data}
            onSave={(p) => save.mutate(p)}
            saving={save.isPending}
        />
    );
}

function InstanceSection({ section }: { section: string }) {
    const [secret, setSecret] = useState<SecretInfo | null>(null);
    return (
        <div className='space-y-5'>
            {section === 'users' && <UsersSection onSecret={setSecret} />}
            {section === 'invites' && <InvitesSection onSecret={setSecret} />}
            {section === 'api-keys' && <ApiKeysSection onSecret={setSecret} />}
            <SecretDialog secret={secret} onClose={() => setSecret(null)} />
        </div>
    );
}

function SettingsForm({
    part,
    settings,
    onSave,
    saving,
}: {
    part: 'agents' | 'fallbacks';
    settings: Settings;
    onSave: (patch: Partial<Settings>) => void;
    saving: boolean;
}) {
    const [agents, setAgents] = useState(() => structuredClone(settings.agents));
    const [autopilot, setAutopilot] = useState(settings.limits.autopilot);
    const [fallbacks, setFallbacks] = useState(() =>
        settings.fallbacks.map((f, i) => ({ id: i, runner: f.runner, model: f.model }))
    );
    useEffect(() => {
        setAgents(structuredClone(settings.agents));
        setAutopilot(settings.limits.autopilot);
        setFallbacks(settings.fallbacks.map((f, i) => ({ id: i, runner: f.runner, model: f.model })));
    }, [settings]);
    return (
        <div className='space-y-5'>
            {part === 'agents' && (
                <>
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
                                                onChange={(runner) =>
                                                    setAgents({ ...agents, [role]: { ...agent, runner } })
                                                }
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
                                                    setAgents({
                                                        ...agents,
                                                        [role]: { ...agent, model: e.target.value },
                                                    })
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
                </>
            )}

            {part === 'fallbacks' && (
                <section className='rounded-2xl border border-line bg-surface p-5'>
                    <p className='mb-3 text-sm text-ink-3'>Tried in order, top first.</p>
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
            )}

            <div className='flex justify-end'>
                <Button
                    variant='primary'
                    busy={saving}
                    onClick={() =>
                        onSave(
                            part === 'agents'
                                ? { agents, limits: { autopilot, auto_merge: settings.limits.auto_merge } }
                                : { fallbacks: fallbacks.map(({ runner, model }) => ({ runner, model })) }
                        )
                    }
                >
                    Save settings
                </Button>
            </div>
        </div>
    );
}

function SecretsPanel({ project }: { project: string }) {
    const query = useSecrets(project);
    const setSecret = useSetSecret(project);
    const removeSecret = useRemoveSecret(project);
    const [name, setName] = useState('');
    const [value, setValue] = useState('');
    const [pendingRemove, setPendingRemove] = useState<SecretMetadata | null>(null);

    function submit(event: React.FormEvent) {
        event.preventDefault();
        const cleanName = name.trim();
        if (!isValidSecretName(cleanName)) {
            toast('Use an uppercase env name like API_KEY (AKOSO_* is reserved)', true);
            return;
        }
        if (!value) {
            toast('Enter a secret value', true);
            return;
        }
        setSecret.mutate(
            { name: cleanName, value },
            {
                onSuccess: () => {
                    setName('');
                    setValue('');
                },
            }
        );
    }

    return (
        <div className='space-y-4'>
            <section className='rounded-2xl border border-line bg-surface p-4 sm:p-5'>
                <h2 className='text-[15px] font-semibold text-ink'>Secrets</h2>
                <p className='mt-1 text-sm text-ink-3'>
                    Injected as environment variables into agent runs for this project and masked as <code>***</code> in
                    logs and events. Values are encrypted at rest and never shown again after saving.
                </p>
                <form className='mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]' onSubmit={submit}>
                    <Field label='Name'>
                        <Input
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            placeholder='API_KEY'
                            autoComplete='off'
                            aria-label='Secret name'
                        />
                    </Field>
                    <Field label='Value'>
                        <Input
                            type='password'
                            value={value}
                            onChange={(e) => setValue(e.target.value)}
                            placeholder='New value'
                            autoComplete='new-password'
                            aria-label='Secret value'
                        />
                    </Field>
                    <div className='flex items-end'>
                        <Button type='submit' variant='primary' busy={setSecret.isPending} className='w-full sm:w-auto'>
                            Save secret
                        </Button>
                    </div>
                </form>
            </section>

            <section className='rounded-2xl border border-line bg-surface p-4 sm:p-5'>
                <h2 className='text-[15px] font-semibold text-ink'>Stored secrets</h2>
                <p className='mt-1 text-sm text-ink-3'>Names only. A saved value cannot be read back from the API.</p>
                {query.isLoading && <Skeleton className='mt-3 h-20' />}
                {query.error && <p className='mt-3 text-sm text-bad'>{query.error.message}</p>}
                {query.data && query.data.length === 0 && (
                    <p className='mt-4 rounded-xl border border-dashed border-line-strong px-4 py-6 text-center text-sm text-ink-3'>
                        No secrets stored for this project yet.
                    </p>
                )}
                {query.data && query.data.length > 0 && (
                    <ul className='mt-2 divide-y divide-line'>
                        {query.data.map((secret) => (
                            <li key={secret.id} className='flex flex-wrap items-center gap-2 py-3'>
                                <div className='min-w-0 flex-1 basis-40'>
                                    <p className='truncate font-mono text-[13px] font-medium text-ink'>{secret.name}</p>
                                    <p className='tnum text-xs text-ink-3' title={secret.updatedAt}>
                                        Updated {relativeTime(secret.updatedAt)}
                                        {secret.updatedBy ? ` by ${secret.updatedBy}` : ''}
                                    </p>
                                </div>
                                <Badge tone='idle'>value hidden</Badge>
                                <Button size='sm' variant='danger' onClick={() => setPendingRemove(secret)}>
                                    Remove
                                </Button>
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            <ConfirmDialog
                open={pendingRemove !== null}
                onOpenChange={(open) => !open && setPendingRemove(null)}
                title='Remove secret'
                description={pendingRemove ? `Remove ${pendingRemove.name} from ${project}?` : undefined}
                confirmLabel='Remove secret'
                busy={removeSecret.isPending}
                onConfirm={() => {
                    if (!pendingRemove) return;
                    removeSecret.mutate(pendingRemove.name, { onSuccess: () => setPendingRemove(null) });
                }}
            >
                <p className='text-sm text-ink-2'>
                    Agent runs will no longer receive this environment variable. The stored value cannot be recovered.
                </p>
            </ConfirmDialog>
        </div>
    );
}

function diffLineClass(line: string): string {
    if (line.startsWith('+++') || line.startsWith('---')) return 'text-ink-3';
    if (line.startsWith('@@')) return 'text-accent';
    if (line.startsWith('+')) return 'bg-done-soft text-done';
    if (line.startsWith('-')) return 'bg-bad-soft text-bad';
    return 'text-ink-2';
}

function DiffView({ entry }: { entry: ConfigHistoryEntry }) {
    const lines = entry.diff ? entry.diff.replace(/\n$/, '').split('\n') : [];
    if (!lines.length) {
        return <p className='mt-3 text-sm text-ink-3'>No visible changes in this snapshot.</p>;
    }
    return (
        <div className='mt-3 min-w-0 overflow-x-auto rounded-xl border border-line bg-bg py-2 font-mono text-xs leading-relaxed'>
            {lines.map((line, index) => (
                <div
                    // biome-ignore lint/suspicious/noArrayIndexKey: diff lines are positional
                    key={index}
                    className={`min-w-max px-3 whitespace-pre ${diffLineClass(line)}`}
                >
                    {line || ' '}
                </div>
            ))}
        </div>
    );
}

function HistoryPanel({ project, canRollback }: { project: string; canRollback: boolean }) {
    const query = useConfigHistory(project);
    const rollback = useRollbackConfigHistory(project);
    const [pending, setPending] = useState<ConfigHistoryEntry | null>(null);

    if (query.isLoading) return <Skeleton className='h-64' />;
    if (query.error) {
        return (
            <p className='rounded-2xl border border-line bg-surface px-5 py-4 text-sm text-bad'>
                {query.error.message}
            </p>
        );
    }
    const entries = query.data ?? [];
    return (
        <div className='space-y-4'>
            <div>
                <h2 className='text-[15px] font-semibold text-ink'>Config history</h2>
                <p className='mt-1 text-sm text-ink-3'>
                    Every change to this project’s config and agent files, with who made it and the diff. Roll back
                    restores a snapshot and records the rollback as a new entry.
                </p>
            </div>
            {entries.length === 0 ? (
                <p className='rounded-2xl border border-dashed border-line-strong px-5 py-8 text-center text-sm text-ink-3'>
                    No config changes recorded yet.
                </p>
            ) : (
                <ul className='space-y-3'>
                    {entries.map((entry) => (
                        <li key={entry.id} className='min-w-0 rounded-2xl border border-line bg-surface p-4 sm:p-5'>
                            <div className='flex flex-wrap items-center gap-2'>
                                <span className='tnum font-mono text-xs text-ink-3'>#{entry.id}</span>
                                <Badge
                                    tone={
                                        entry.target === 'agent' ? 'merge' : entry.target === 'config' ? 'live' : 'idle'
                                    }
                                >
                                    {entry.target}
                                </Badge>
                                <span className='min-w-0 truncate font-mono text-[13px] text-ink'>{entry.path}</span>
                                {canRollback && (
                                    <Button
                                        size='sm'
                                        variant='secondary'
                                        icon={<RotateCcw className='size-3.5' />}
                                        onClick={() => setPending(entry)}
                                        disabled={rollback.isPending && rollback.variables === entry.id}
                                    >
                                        Roll back
                                    </Button>
                                )}
                            </div>
                            <p className='mt-1.5 text-sm text-ink-2'>
                                {entry.who ?? 'unknown'}
                                {entry.action ? ` · ${entry.action}` : ''}
                                {entry.message ? ` · ${entry.message}` : ''}
                            </p>
                            <p className='tnum mt-0.5 text-xs text-ink-3' title={entry.createdAt}>
                                {entry.createdAt.replace('T', ' ').slice(0, 19)}
                            </p>
                            <DiffView entry={entry} />
                        </li>
                    ))}
                </ul>
            )}
            <Dialog
                open={pending !== null}
                onOpenChange={(open) => !open && setPending(null)}
                title={pending ? `Roll back config history #${pending.id}` : 'Roll back config'}
                description={
                    pending
                        ? `Restore ${pending.path} to this snapshot? The current content is saved as a new history entry.`
                        : undefined
                }
                footer={
                    <>
                        <Button variant='ghost' onClick={() => setPending(null)}>
                            Cancel
                        </Button>
                        <Button
                            variant='danger'
                            busy={rollback.isPending}
                            onClick={() => {
                                if (!pending) return;
                                rollback.mutate(pending.id, { onSuccess: () => setPending(null) });
                            }}
                        >
                            Roll back
                        </Button>
                    </>
                }
            >
                {pending && <DiffView entry={pending} />}
            </Dialog>
        </div>
    );
}

// ---------------------------------------------------------------- admin: users, invites, keys

interface SecretInfo {
    title: string;
    description: string;
    value: string;
    warning?: string;
}

function SecretDialog({ secret, onClose }: { secret: SecretInfo | null; onClose: () => void }) {
    return (
        <Dialog
            open={secret !== null}
            onOpenChange={(open) => !open && onClose()}
            title={secret?.title ?? ''}
            description={secret?.description}
            footer={
                <Button variant='primary' onClick={onClose}>
                    Done
                </Button>
            }
        >
            {secret && (
                <div className='space-y-3'>
                    {secret.warning && (
                        <p className='rounded-lg border border-line bg-wait-soft px-3 py-2 text-[13px] text-warn-ink'>
                            {secret.warning}
                        </p>
                    )}
                    <CopyField value={secret.value} label={secret.title} />
                </div>
            )}
        </Dialog>
    );
}

function ConfirmDialog({
    open,
    onOpenChange,
    title,
    description,
    confirmLabel,
    busy,
    onConfirm,
    children,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    title: string;
    description?: string;
    confirmLabel: string;
    busy: boolean;
    onConfirm: () => void;
    children: ReactNode;
}) {
    return (
        <Dialog
            open={open}
            onOpenChange={onOpenChange}
            title={title}
            description={description}
            footer={
                <>
                    <Button variant='ghost' onClick={() => onOpenChange(false)}>
                        Cancel
                    </Button>
                    <Button variant='danger' busy={busy} onClick={onConfirm}>
                        {confirmLabel}
                    </Button>
                </>
            }
        >
            {children}
        </Dialog>
    );
}

function UsersSection({ onSecret }: { onSecret: (secret: SecretInfo) => void }) {
    const me = useMe();
    const client = useQueryClient();
    const [pendingRemove, setPendingRemove] = useState<User | null>(null);
    const users = useQuery({ queryKey: keys.users, queryFn: api.users, retry: false });
    const reset = useMutation({
        mutationFn: (id: string) => api.resetUserPassword(id),
        onSuccess: (link) => {
            onSecret({
                title: 'Password reset link',
                description: `Send this link to ${link.email}. It works once and expires ${expiryLabel(link.expiresAt)}.`,
                value: link.url,
            });
        },
        onError: (error) => toast(error.message, true),
    });
    const remove = useMutation({
        mutationFn: (id: string) => api.removeUser(id),
        onSuccess: () => {
            toast('User removed');
            setPendingRemove(null);
            void client.invalidateQueries();
        },
        onError: (error) => toast(error.message, true),
    });

    return (
        <section className='rounded-2xl border border-line bg-surface p-5'>
            <div className='flex flex-wrap items-center gap-2'>
                <h3 className='text-[15px] font-semibold text-ink'>Users</h3>
                {users.data && <span className='tnum text-[13px] text-ink-3'>{users.data.length}</span>}
            </div>
            {users.isLoading && <Skeleton className='mt-3 h-24' />}
            {users.error && <p className='mt-3 text-sm text-bad'>{users.error.message}</p>}
            {users.data && (
                <ul className='mt-2 divide-y divide-line'>
                    {users.data.map((user) => (
                        <li key={user.id} className='flex flex-wrap items-center gap-2 py-3'>
                            <div className='min-w-0 flex-1 basis-44'>
                                <p className='truncate text-sm font-medium text-ink'>
                                    {user.name || user.email}
                                    {user.id === me.data?.id && (
                                        <span className='ml-1 text-xs font-normal text-ink-3'>(you)</span>
                                    )}
                                </p>
                                <p className='truncate text-xs text-ink-3'>{user.email}</p>
                            </div>
                            <Badge tone={isInstanceAdmin(user) ? 'merge' : 'idle'}>
                                {isInstanceAdmin(user) ? 'admin' : 'user'}
                            </Badge>
                            <div className='flex flex-wrap gap-1.5'>
                                <Button
                                    size='sm'
                                    variant='ghost'
                                    busy={reset.isPending && reset.variables === user.id}
                                    onClick={() => reset.mutate(user.id)}
                                >
                                    Reset password
                                </Button>
                                {user.id !== me.data?.id && (
                                    <Button size='sm' variant='danger' onClick={() => setPendingRemove(user)}>
                                        Remove
                                    </Button>
                                )}
                            </div>
                        </li>
                    ))}
                </ul>
            )}
            <ConfirmDialog
                open={pendingRemove !== null}
                onOpenChange={(open) => !open && setPendingRemove(null)}
                title='Remove user'
                description={pendingRemove ? `Remove ${pendingRemove.email}?` : undefined}
                confirmLabel='Remove user'
                busy={remove.isPending}
                onConfirm={() => pendingRemove && remove.mutate(pendingRemove.id)}
            >
                <p className='text-sm text-ink-2'>
                    They will be signed out and lose access to every project. Their content stays.
                </p>
            </ConfirmDialog>
        </section>
    );
}

function InvitesSection({ onSecret }: { onSecret: (secret: SecretInfo) => void }) {
    const client = useQueryClient();
    const [email, setEmail] = useState('');
    const [name, setName] = useState('');
    const [admin, setAdmin] = useState(false);
    const invites = useQuery({ queryKey: keys.invites, queryFn: api.invites, retry: false });
    const create = useMutation({
        mutationFn: () => api.createInvite({ email: email.trim(), name: name.trim() || undefined, admin }),
        onSuccess: (invite) => {
            toast('Invite created');
            onSecret({
                title: 'Invite link',
                description: `Send this link to ${invite.email}. It works once and expires ${expiryLabel(invite.expiresAt)}.`,
                value: invite.url,
                warning: 'Copy this link now. It will not be shown again.',
            });
            setEmail('');
            setName('');
            setAdmin(false);
            void client.invalidateQueries({ queryKey: keys.invites });
        },
        onError: (error) => toast(error.message, true),
    });

    return (
        <section className='rounded-2xl border border-line bg-surface p-5'>
            <div className='flex flex-wrap items-center gap-2'>
                <h3 className='text-[15px] font-semibold text-ink'>Invites</h3>
                {invites.data && <span className='tnum text-[13px] text-ink-3'>{invites.data.length} pending</span>}
            </div>
            <p className='mt-1 text-sm text-ink-3'>
                Invites are links valid for 7 days. The person sets their name and password.
            </p>
            <form
                className='mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end'
                onSubmit={(e) => {
                    e.preventDefault();
                    if (!email.trim()) return;
                    create.mutate();
                }}
            >
                <Field label='Email'>
                    <Input
                        type='email'
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder='person@example.com'
                        required
                    />
                </Field>
                <Field label='Name (optional)'>
                    <Input value={name} onChange={(e) => setName(e.target.value)} placeholder='Their name' />
                </Field>
                <Button
                    type='submit'
                    variant='primary'
                    icon={<UserPlus className='size-4' />}
                    busy={create.isPending}
                    disabled={!email.trim()}
                    className='h-10'
                >
                    Invite
                </Button>
                <label className='flex items-center gap-2 text-[13px] text-ink-2 sm:col-span-3'>
                    <input
                        type='checkbox'
                        checked={admin}
                        onChange={(e) => setAdmin(e.target.checked)}
                        className='size-4'
                    />
                    Instance admin — can manage every project, user and API key
                </label>
            </form>
            {invites.isLoading && <Skeleton className='mt-3 h-16' />}
            {invites.error && <p className='mt-3 text-sm text-bad'>{invites.error.message}</p>}
            {invites.data && invites.data.length > 0 && (
                <ul className='mt-4 divide-y divide-line border-t border-line'>
                    {invites.data.map((invite) => (
                        <li key={invite.id} className='flex flex-wrap items-center gap-2 py-2.5'>
                            <div className='min-w-0 flex-1 basis-44'>
                                <p className='truncate text-sm font-medium text-ink'>{invite.email}</p>
                                {invite.name && <p className='truncate text-xs text-ink-3'>{invite.name}</p>}
                            </div>
                            {invite.admin && <Badge tone='merge'>admin</Badge>}
                            <span className='text-xs text-ink-3'>expires {expiryLabel(invite.expiresAt)}</span>
                        </li>
                    ))}
                </ul>
            )}
            {invites.data && invites.data.length === 0 && (
                <p className='mt-4 text-sm text-ink-3'>No pending invites.</p>
            )}
        </section>
    );
}

function ApiKeysSection({ onSecret }: { onSecret: (secret: SecretInfo) => void }) {
    const client = useQueryClient();
    const [name, setName] = useState('');
    const [pendingRevoke, setPendingRevoke] = useState<ApiKeySummary | null>(null);
    const list = useQuery({ queryKey: keys.apiKeys, queryFn: api.apiKeys, retry: false });
    const create = useMutation({
        mutationFn: () => api.createApiKey(name.trim() || undefined),
        onSuccess: (created) => {
            toast('API key created');
            onSecret({
                title: 'New API key',
                description: `${created.name || 'API key'} can be used by the CLI, scripts or another machine.`,
                value: created.key,
                warning: 'Copy this key now. It will not be shown again.',
            });
            setName('');
            void client.invalidateQueries({ queryKey: keys.apiKeys });
        },
        onError: (error) => toast(error.message, true),
    });
    const revoke = useMutation({
        mutationFn: (id: string) => api.revokeApiKey(id),
        onSuccess: () => {
            toast('API key revoked');
            setPendingRevoke(null);
            void client.invalidateQueries({ queryKey: keys.apiKeys });
        },
        onError: (error) => toast(error.message, true),
    });

    return (
        <section className='rounded-2xl border border-line bg-surface p-5'>
            <div className='flex flex-wrap items-center gap-2'>
                <h3 className='text-[15px] font-semibold text-ink'>API keys</h3>
                {list.data && <span className='tnum text-[13px] text-ink-3'>{list.data.length}</span>}
            </div>
            <p className='mt-1 text-sm text-ink-3'>
                Keys work as <code className='font-mono text-xs'>Authorization: Bearer &lt;key&gt;</code> from the CLI
                or another machine.
            </p>
            <form
                className='mt-4 flex flex-col gap-2 sm:flex-row sm:items-end'
                onSubmit={(e) => {
                    e.preventDefault();
                    create.mutate();
                }}
            >
                <div className='min-w-0 flex-1'>
                    <Field label='Key name'>
                        <Input
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            placeholder='laptop or CI'
                            maxLength={32}
                        />
                    </Field>
                </div>
                <Button
                    type='submit'
                    variant='primary'
                    icon={<KeyRound className='size-4' />}
                    busy={create.isPending}
                    className='h-10'
                >
                    Create key
                </Button>
            </form>
            {list.isLoading && <Skeleton className='mt-3 h-16' />}
            {list.error && <p className='mt-3 text-sm text-bad'>{list.error.message}</p>}
            {list.data && list.data.length > 0 && (
                <ul className='mt-4 divide-y divide-line border-t border-line'>
                    {list.data.map((key) => (
                        <li key={key.id} className='flex flex-wrap items-center gap-2 py-3'>
                            <div className='min-w-0 flex-1 basis-44'>
                                <p className='truncate text-sm font-medium text-ink'>{key.name || 'API key'}</p>
                                <p className='truncate font-mono text-xs text-ink-3'>
                                    {key.prefix ?? ''}
                                    {key.start ?? ''}… {key.userEmail && `· ${key.userEmail}`}
                                </p>
                                <p className='text-xs text-ink-3'>
                                    Created {relativeTime(key.createdAt)} · last used{' '}
                                    {key.lastRequest ? relativeTime(key.lastRequest) : 'never'}
                                </p>
                            </div>
                            {key.enabled ? (
                                <Button
                                    size='sm'
                                    variant='danger'
                                    onClick={() => setPendingRevoke(key)}
                                    className='h-9'
                                >
                                    Revoke
                                </Button>
                            ) : (
                                <Badge>revoked</Badge>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {list.data && list.data.length === 0 && <p className='mt-4 text-sm text-ink-3'>No API keys yet.</p>}
            <ConfirmDialog
                open={pendingRevoke !== null}
                onOpenChange={(open) => !open && setPendingRevoke(null)}
                title='Revoke API key'
                description={pendingRevoke ? `Revoke ${pendingRevoke.name || 'this key'}?` : undefined}
                confirmLabel='Revoke key'
                busy={revoke.isPending}
                onConfirm={() => pendingRevoke && revoke.mutate(pendingRevoke.id)}
            >
                <p className='text-sm text-ink-2'>Any script or machine using this key will be refused immediately.</p>
            </ConfirmDialog>
        </section>
    );
}
