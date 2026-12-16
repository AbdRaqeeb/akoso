/** Costs page: budget bars, totals, monthly SVG bar chart and a grouped breakdown table. */

import { Coins, Pencil, Plus, Target, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, cx, Dialog, Empty, Field, Input, Select, Skeleton } from '@/components/ui';
import {
    BUDGET_SCOPE_LABEL,
    BUDGET_STATE_LABEL,
    budgetBarClass,
    budgetBarPercent,
    budgetLabel,
    budgetPercentText,
    budgetStateTone,
} from '@/lib/budgets';
import { COST_BY_OPTIONS, formatTokens, formatUsd, monthBars } from '@/lib/costs';
import {
    useBudgets,
    useCosts,
    useDeleteBudget,
    useMe,
    usePortfolios,
    useProjectPermissionsMap,
    useProjects,
    useSaveBudget,
} from '@/lib/hooks';
import { isInstanceAdmin } from '@/lib/permissions';
import { BUDGET_SCOPES, type BudgetScope, type BudgetStatus, type CostGroupBy } from '@/lib/types';

function StatCard({ label, value, hint }: { label: string; value: string; hint?: string }) {
    return (
        <div className='rounded-2xl border border-line bg-surface px-4 py-3.5'>
            <p className='text-xs text-ink-3'>{label}</p>
            <p className='tnum mt-1 text-xl font-semibold tracking-[-0.01em] text-ink' title={hint}>
                {value}
            </p>
            {hint && <p className='tnum mt-0.5 hidden text-[11px] text-ink-3 sm:block'>{hint}</p>}
        </div>
    );
}

function CostChartSection({
    monthly,
}: {
    monthly: { month: string; costUsd: number; tokensTotal: number; runs: number }[];
}) {
    if (!monthly.length) {
        return (
            <Empty icon={<Coins className='size-7' />} title='No costs recorded yet'>
                Cost rows appear here after an agent session finishes.
            </Empty>
        );
    }
    const chart = monthBars(monthly);
    const description = monthly.map((point) => `${point.month}: ${formatUsd(point.costUsd)}`).join(', ');
    return (
        <div className='rounded-2xl border border-line bg-surface p-4 sm:p-5'>
            <h2 className='text-[15px] font-semibold text-ink'>Spend by month</h2>
            <p className='mt-0.5 text-xs text-ink-3'>UTC months, from recorded session costs.</p>
            <svg
                viewBox={`0 0 ${chart.width} ${chart.height}`}
                className='mt-4 h-auto w-full'
                role='img'
                aria-label={`Monthly cost bar chart. ${description}`}
            >
                <title>Monthly cost bar chart: {description}</title>
                <line
                    x1={chart.paddingLeft}
                    y1={chart.baselineY}
                    x2={chart.width - chart.paddingRight}
                    y2={chart.baselineY}
                    className='stroke-line'
                    strokeWidth='1'
                />
                {chart.bars.map((bar) => (
                    <g key={bar.month}>
                        <rect
                            x={bar.x}
                            y={bar.costUsd > 0 ? bar.y : chart.baselineY - 1}
                            width={bar.width}
                            height={bar.costUsd > 0 ? Math.max(bar.height, 2) : 1}
                            rx='4'
                            className={bar.costUsd > 0 ? 'fill-accent' : 'fill-line'}
                        >
                            <title>{`${bar.month}: ${formatUsd(bar.costUsd)}`}</title>
                        </rect>
                        {bar.showLabel && (
                            <text
                                x={bar.cx}
                                y={chart.height - 10}
                                textAnchor='middle'
                                className='fill-ink-3'
                                style={{ fontSize: 11 }}
                            >
                                {bar.label}
                            </text>
                        )}
                    </g>
                ))}
            </svg>
        </div>
    );
}

function BudgetDialog({
    budget,
    admin,
    projects,
    portfolios,
    saving,
    onClose,
    onSave,
}: {
    budget: BudgetStatus | null;
    admin: boolean;
    projects: string[];
    portfolios: { id: string; name: string }[];
    saving: boolean;
    onClose: () => void;
    onSave: (input: { id?: number; scope: BudgetScope; target: string; monthlyCapUsd: number }) => void;
}) {
    const [scope, setScope] = useState<BudgetScope>(budget?.scope ?? 'project');
    const [target, setTarget] = useState(budget?.target ?? projects[0] ?? '');
    const [cap, setCap] = useState(budget ? String(budget.monthlyCapUsd) : '');
    const capValue = Number(cap);
    const validCap = Number.isFinite(capValue) && capValue > 0;
    const valid = validCap && target.trim().length > 0;
    const scopes: readonly BudgetScope[] = admin ? BUDGET_SCOPES : ['project'];
    const targetOptions = target && !projects.includes(target) ? [target, ...projects] : projects;
    const portfolioOptions =
        target && !portfolios.some((p) => p.id === target) ? [{ id: target, name: target }, ...portfolios] : portfolios;
    const changeScope = (next: BudgetScope) => {
        setScope(next);
        if (next === 'portfolio') setTarget(portfolios[0]?.id ?? 'default');
        else if (next === 'project') setTarget(projects[0] ?? '');
        else setTarget('');
    };
    return (
        <Dialog
            open
            onOpenChange={(open) => {
                if (!open) onClose();
            }}
            title={budget ? 'Edit budget' : 'Add budget'}
            description='A monthly USD cap. At 80% you get a warning; at 100% new work in that scope pauses.'
            footer={
                <>
                    <Button variant='ghost' onClick={onClose}>
                        Cancel
                    </Button>
                    <Button
                        variant='primary'
                        busy={saving}
                        disabled={!valid}
                        onClick={() => {
                            if (!valid) return;
                            onSave({
                                ...(budget ? { id: budget.id } : {}),
                                scope,
                                target: target.trim(),
                                monthlyCapUsd: capValue,
                            });
                        }}
                    >
                        Save budget
                    </Button>
                </>
            }
        >
            <div className='space-y-4'>
                {!budget && (
                    <Field label='Scope'>
                        <Select
                            value={scope}
                            onChange={(value) => changeScope(value as BudgetScope)}
                            aria-label='Scope'
                        >
                            {scopes.map((item) => (
                                <option key={item} value={item}>
                                    {BUDGET_SCOPE_LABEL[item]}
                                </option>
                            ))}
                        </Select>
                    </Field>
                )}
                <Field
                    label='Target'
                    hint={
                        scope === 'project'
                            ? 'Project name'
                            : scope === 'agent'
                              ? 'Named agent (spend across all projects)'
                              : 'Portfolio (id, slug or name; default is the built-in portfolio)'
                    }
                >
                    {scope === 'project' ? (
                        <Select value={target} onChange={setTarget} aria-label='Target project'>
                            {targetOptions.length === 0 && <option value=''>No projects</option>}
                            {targetOptions.map((name) => (
                                <option key={name} value={name}>
                                    {name}
                                </option>
                            ))}
                        </Select>
                    ) : scope === 'portfolio' ? (
                        <Select
                            value={target}
                            onChange={setTarget}
                            aria-label='Target portfolio'
                            disabled={Boolean(budget)}
                        >
                            {portfolioOptions.length === 0 && <option value='default'>default</option>}
                            {portfolioOptions.map((item) => (
                                <option key={item.id} value={item.id}>
                                    {item.name} ({item.id})
                                </option>
                            ))}
                        </Select>
                    ) : (
                        <Input
                            value={target}
                            onChange={(event) => setTarget(event.target.value)}
                            disabled={Boolean(budget)}
                            placeholder='Agent name'
                            aria-label='Target'
                        />
                    )}
                </Field>
                <Field label='Monthly cap (USD)'>
                    <Input
                        type='number'
                        min='0.01'
                        step='0.01'
                        inputMode='decimal'
                        value={cap}
                        onChange={(event) => setCap(event.target.value)}
                        placeholder='10.00'
                        aria-label='Monthly cap (USD)'
                    />
                </Field>
            </div>
        </Dialog>
    );
}

function BudgetSection({
    projects,
    portfolios,
    admin,
    canManage,
    canCreate,
}: {
    projects: string[];
    portfolios: { id: string; name: string }[];
    admin: boolean;
    canManage: (budget: BudgetStatus) => boolean;
    canCreate: boolean;
}) {
    const budgetsQuery = useBudgets();
    const remove = useDeleteBudget();
    const save = useSaveBudget();
    const [formOpen, setFormOpen] = useState(false);
    const [editing, setEditing] = useState<BudgetStatus | null>(null);
    const statuses = budgetsQuery.data ?? [];
    const openNew = () => {
        setEditing(null);
        setFormOpen(true);
    };
    const openEdit = (budget: BudgetStatus) => {
        setEditing(budget);
        setFormOpen(true);
    };
    return (
        <section aria-label='Budgets' className='mb-6 rounded-2xl border border-line bg-surface'>
            <div className='flex flex-wrap items-center gap-2 border-b border-line px-4 py-3.5 sm:px-5'>
                <Target className='size-4 text-ink-3' />
                <h2 className='text-[15px] font-semibold text-ink'>Budgets</h2>
                <span className='text-xs text-ink-3'>Monthly USD caps</span>
                {canCreate && (
                    <Button
                        size='sm'
                        variant='secondary'
                        className='ml-auto'
                        icon={<Plus className='size-3.5' />}
                        onClick={openNew}
                    >
                        Add budget
                    </Button>
                )}
            </div>
            {budgetsQuery.isLoading && (
                <div className='p-4 sm:p-5'>
                    <Skeleton className='h-20' />
                </div>
            )}
            {budgetsQuery.error && (
                <p className='px-4 py-4 text-sm text-bad sm:px-5'>
                    Could not load budgets: {budgetsQuery.error.message}
                </p>
            )}
            {!budgetsQuery.isLoading && !budgetsQuery.error && statuses.length === 0 && (
                <p className='px-4 py-4 text-sm text-ink-3 sm:px-5'>
                    No budgets set. Add a monthly cap for a project, an agent or the portfolio to see a bar here and get
                    a warning at 80%.
                </p>
            )}
            {statuses.length > 0 && (
                <ul className='divide-y divide-line'>
                    {statuses.map((budget) => {
                        const label = budgetLabel(budget);
                        const manageable = canManage(budget);
                        const width = budgetBarPercent(budget.percent);
                        return (
                            <li key={budget.id} className='min-w-0 px-4 py-3.5 sm:px-5'>
                                <div className='flex min-w-0 flex-wrap items-center gap-2'>
                                    <span className='min-w-0 truncate text-sm font-medium text-ink'>{label}</span>
                                    <Badge tone={budget.enabled ? budgetStateTone(budget.state) : 'idle'}>
                                        {budget.enabled ? BUDGET_STATE_LABEL[budget.state] : 'Disabled'}
                                    </Badge>
                                    <span className='tnum ml-auto text-sm text-ink'>
                                        {formatUsd(budget.spendUsd)} / {formatUsd(budget.capUsd)}
                                    </span>
                                </div>
                                <div
                                    className='mt-2 h-2 overflow-hidden rounded-full bg-sunken'
                                    role='progressbar'
                                    aria-label={`${label} budget usage`}
                                    aria-valuemin={0}
                                    aria-valuemax={100}
                                    aria-valuenow={Math.min(100, Math.round(budget.percent))}
                                >
                                    <div
                                        className={cx(
                                            'h-full rounded-full transition-[width]',
                                            budget.enabled ? budgetBarClass(budget.state) : 'bg-line-strong'
                                        )}
                                        style={{ width: `${width}%` }}
                                    />
                                </div>
                                <div className='mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-3'>
                                    <span className='tnum'>{budgetPercentText(budget.percent)}</span>
                                    <span>· {budget.period}</span>
                                    <span>· {formatTokens(budget.tokensTotal)} tokens</span>
                                    {budget.state === 'overridden' && budget.approvalId && (
                                        <span>· override approved #{budget.approvalId}</span>
                                    )}
                                    {manageable && (
                                        <span className='ml-auto flex flex-wrap items-center gap-1.5'>
                                            <Button
                                                size='sm'
                                                variant='secondary'
                                                icon={<Pencil className='size-3.5' />}
                                                onClick={() => openEdit(budget)}
                                            >
                                                Edit
                                            </Button>
                                            <Button
                                                size='sm'
                                                variant='danger'
                                                icon={<Trash2 className='size-3.5' />}
                                                busy={remove.isPending && remove.variables === budget.id}
                                                onClick={() => remove.mutate(budget.id)}
                                            >
                                                Remove
                                            </Button>
                                        </span>
                                    )}
                                </div>
                            </li>
                        );
                    })}
                </ul>
            )}
            {formOpen && (
                <BudgetDialog
                    key={editing ? editing.id : 'new'}
                    budget={editing}
                    admin={admin}
                    projects={projects}
                    portfolios={portfolios}
                    saving={save.isPending}
                    onClose={() => setFormOpen(false)}
                    onSave={(input) =>
                        save.mutate(input, {
                            onSuccess: () => setFormOpen(false),
                        })
                    }
                />
            )}
        </section>
    );
}

export function CostsPage() {
    const projects = useProjects();
    const portfoliosQuery = usePortfolios();
    const me = useMe();
    const projectNames = (projects.data ?? []).map((p) => p.name);
    const permissions = useProjectPermissionsMap(projectNames);
    const admin = isInstanceAdmin(me.data);
    const manageableProjects = projectNames.filter((name) => permissions.can(name, 'settings'));
    const [project, setProject] = useState('');
    const [by, setBy] = useState<CostGroupBy>('agent');
    const [from, setFrom] = useState('');
    const [to, setTo] = useState('');
    const query = useCosts({
        project: project || undefined,
        by,
        from: from || undefined,
        to: to || undefined,
    });
    const report = query.data;
    const byLabel = COST_BY_OPTIONS.find((option) => option.value === by)?.label ?? by;

    return (
        <div className='mx-auto w-full max-w-4xl px-4 py-6 md:px-6 md:py-8'>
            <header className='mb-5'>
                <h1 className='text-[26px] font-semibold tracking-[-0.02em] text-ink'>Costs</h1>
                <p className='mt-1 text-sm text-ink-2'>
                    What agents have spent across your visible projects, by session.
                </p>
            </header>

            <BudgetSection
                projects={admin ? projectNames : manageableProjects}
                portfolios={(portfoliosQuery.data ?? []).map((item) => ({ id: item.id, name: item.name }))}
                admin={admin}
                canManage={(budget) =>
                    budget.scope === 'project' ? permissions.can(budget.target, 'settings') : admin
                }
                canCreate={admin || manageableProjects.length > 0}
            />

            <div className='mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4'>
                <Field label='Project'>
                    <Select value={project} onChange={setProject} aria-label='Project' className='h-9'>
                        <option value=''>All projects</option>
                        {(projects.data ?? []).map((p) => (
                            <option key={p.name} value={p.name}>
                                {p.name}
                            </option>
                        ))}
                    </Select>
                </Field>
                <Field label='Group by'>
                    <Select
                        value={by}
                        onChange={(value) => setBy(value as CostGroupBy)}
                        aria-label='Group by'
                        className='h-9'
                    >
                        {COST_BY_OPTIONS.map((option) => (
                            <option key={option.value} value={option.value}>
                                {option.label}
                            </option>
                        ))}
                    </Select>
                </Field>
                <Field label='From'>
                    <Input
                        type='date'
                        value={from}
                        onChange={(e) => setFrom(e.target.value)}
                        aria-label='From date'
                        className='h-9'
                    />
                </Field>
                <Field label='To'>
                    <Input
                        type='date'
                        value={to}
                        onChange={(e) => setTo(e.target.value)}
                        aria-label='To date'
                        className='h-9'
                    />
                </Field>
            </div>

            {query.isLoading && <Skeleton className='h-64' />}
            {query.error && (
                <p className='rounded-2xl border border-line bg-surface px-5 py-4 text-sm text-bad'>
                    Could not load costs: {query.error.message}
                </p>
            )}
            {report && (
                <div className='space-y-6'>
                    <section aria-label='Totals' className='grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5'>
                        <StatCard
                            label='Total spent'
                            value={formatUsd(report.totals.costUsd)}
                            hint={`${report.totals.runs} run${report.totals.runs === 1 ? '' : 's'}`}
                        />
                        <StatCard
                            label='Tokens in'
                            value={formatTokens(report.totals.tokensIn)}
                            hint={report.totals.tokensIn.toLocaleString()}
                        />
                        <StatCard
                            label='Tokens out'
                            value={formatTokens(report.totals.tokensOut)}
                            hint={report.totals.tokensOut.toLocaleString()}
                        />
                        <StatCard
                            label='Tokens total'
                            value={formatTokens(report.totals.tokensTotal)}
                            hint={
                                report.totals.tokensCached
                                    ? `${report.totals.tokensCached.toLocaleString()} cached`
                                    : report.totals.tokensTotal.toLocaleString()
                            }
                        />
                        <StatCard
                            label='Runs'
                            value={String(report.totals.runs)}
                            hint={`${report.totals.runs === 1 ? 'session' : 'sessions'} grouped`}
                        />
                    </section>

                    <CostChartSection monthly={report.monthly} />

                    <section aria-label={`Breakdown by ${byLabel}`}>
                        <div className='rounded-2xl border border-line bg-surface'>
                            <div className='flex items-baseline gap-2 border-b border-line px-4 py-3.5 sm:px-5'>
                                <h2 className='text-[15px] font-semibold text-ink'>By {byLabel}</h2>
                                <span className='tnum text-xs text-ink-3'>{report.buckets.length}</span>
                            </div>
                            {report.buckets.length ? (
                                <div className='overflow-x-auto'>
                                    <table className='w-full min-w-[520px] text-left text-sm'>
                                        <thead className='text-xs text-ink-3'>
                                            <tr className='border-b border-line'>
                                                <th className='px-4 py-2 font-medium sm:px-5'>{byLabel}</th>
                                                <th className='px-3 py-2 text-right font-medium'>Cost</th>
                                                <th className='px-3 py-2 text-right font-medium'>Tokens</th>
                                                <th className='px-3 py-2 text-right font-medium'>Runs</th>
                                            </tr>
                                        </thead>
                                        <tbody className='divide-y divide-line'>
                                            {report.buckets.map((bucket) => (
                                                <tr key={bucket.key}>
                                                    <td className='px-4 py-2.5 font-medium text-ink [overflow-wrap:anywhere] sm:px-5'>
                                                        {bucket.label}
                                                    </td>
                                                    <td className='tnum px-3 py-2.5 text-right text-ink'>
                                                        {formatUsd(bucket.costUsd)}
                                                    </td>
                                                    <td className='tnum px-3 py-2.5 text-right text-[13px] text-ink-2'>
                                                        <span
                                                            title={`${bucket.tokensIn.toLocaleString()} in · ${bucket.tokensOut.toLocaleString()} out · ${bucket.tokensCached.toLocaleString()} cached`}
                                                        >
                                                            {formatTokens(bucket.tokensTotal)}
                                                        </span>
                                                    </td>
                                                    <td className='tnum px-3 py-2.5 text-right text-ink-2'>
                                                        {bucket.runs}
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            ) : (
                                <p className='px-5 py-6 text-sm text-ink-3'>No cost rows for this filter.</p>
                            )}
                        </div>
                    </section>
                </div>
            )}
        </div>
    );
}
