import { z } from 'zod';

const goalStatus = z.enum(['active', 'paused', 'done', 'cancelled']);

export const issueCreateSchema = z.object({
    title: z.string().min(1, 'title is required'),
    body: z.string().optional(),
    acceptance: z.array(z.string()).optional(),
    labels: z.array(z.string()).optional(),
    blockedBy: z.array(z.string()).optional(),
    status: z.string().optional(),
    priority: z.number().int().min(0).max(4).optional(),
    assignee: z.string().optional(),
    parentKey: z.string().optional(),
    goalId: z.number().int().positive().nullable().optional(),
});

export const issuePatchSchema = z.object({
    title: z.string().optional(),
    body: z.string().optional(),
    acceptance: z.array(z.string()).optional(),
    labels: z.array(z.string()).optional(),
    status: z.string().optional(),
    priority: z.number().int().min(0).max(4).optional(),
    assignee: z.string().nullable().optional(),
    parentKey: z.string().nullable().optional(),
    goalId: z.number().int().positive().nullable().optional(),
    blockedReason: z.string().nullable().optional(),
    blockedAt: z.string().nullable().optional(),
});

export const goalCreateSchema = z.object({
    title: z.string().trim().min(1, 'title is required'),
    body: z.string().optional(),
    project: z.string().trim().min(1).nullable().optional(),
    portfolioId: z.string().trim().min(1, 'portfolioId must not be empty').optional(),
    parentId: z.number().int().positive().nullable().optional(),
    status: goalStatus.optional(),
    ownerAgent: z.string().trim().min(1).nullable().optional(),
});

export const goalPatchSchema = z.object({
    title: z.string().trim().min(1, 'title is required').optional(),
    body: z.string().optional(),
    parentId: z.number().int().positive().nullable().optional(),
    status: goalStatus.optional(),
    ownerAgent: z.string().trim().min(1).nullable().optional(),
});

export const goalPlanSchema = z.object({
    project: z.string().trim().min(1, 'project must not be empty').optional(),
});

export const runActionSchema = z.object({
    action: z.enum(['run', 'resume', 'verify', 'merge', 'clean']),
    note: z.string().optional(),
});

export const problemActionSchema = z.object({
    action: z.enum([
        'resolve',
        'agent-fix',
        'answer',
        'retry-merge',
        'mark-merged',
        'merge',
        'resume',
        'reverify',
        'unblock',
        'run-fresh',
        'clean',
        'stash',
        'commit-base',
        'push',
        'stop',
        'raise-cap',
        'override-once',
        'open',
    ]),
    note: z.string().optional(),
    message: z.string().optional(),
    amount: z.number().finite().positive('amount must be positive').optional(),
    monthlyCapUsd: z.number().finite().positive('monthlyCapUsd must be positive').optional(),
});

export const conflictActionSchema = z.object({
    action: z.enum(['start', 'finish', 'abort']),
    message: z.string().optional(),
    next: z.enum(['merge', 'verify']).optional(),
});

export const conflictFinishSchema = z.object({
    message: z.string().optional(),
    next: z.enum(['merge', 'verify']).optional(),
});

export const conflictFileSchema = z
    .object({
        resolution: z.enum(['ours', 'theirs', 'content', 'delete']).optional(),
        mode: z.enum(['ours', 'theirs', 'content', 'delete']).optional(),
        content: z.string().optional(),
    })
    .refine((value) => value.resolution !== undefined || value.mode !== undefined, {
        message: 'resolution is required',
        path: ['resolution'],
    });

export const previewActionSchema = z.object({
    action: z.enum(['start', 'stop', 'restart']),
});

export const chatMessageSchema = z.object({
    message: z.string().trim().min(1, 'message is required').max(20_000, 'message is too long'),
});

export const configHistoryQuerySchema = z.object({
    project: z.string().trim().min(1, 'project must not be empty').optional(),
    target: z.enum(['config', 'agent', 'settings']).optional(),
    limit: z.coerce.number().int().min(1).max(500).optional(),
});

export const agentPatchSchema = z.object({
    paused: z.boolean(),
});

const routineTemplateSchema = z.object({
    title: z.string().trim().min(1, 'issueTemplate.title is required'),
    body: z.string().optional(),
    acceptance: z.array(z.string()).optional(),
    labels: z.array(z.string()).optional(),
    priority: z.number().int().min(0).max(4).optional(),
});

export const routineCreateSchema = z.object({
    name: z.string().trim().min(1, 'name is required'),
    cron: z.string().trim().min(1, 'cron is required'),
    issueTemplate: routineTemplateSchema,
    assignee: z.string().trim().min(1).nullable().optional(),
    enabled: z.boolean().optional(),
});

export const routinePatchSchema = z.object({
    name: z.string().trim().min(1, 'name is required').optional(),
    cron: z.string().trim().min(1, 'cron is required').optional(),
    issueTemplate: routineTemplateSchema.optional(),
    assignee: z.string().trim().min(1).nullable().optional(),
    enabled: z.boolean().optional(),
    rotateSecret: z.boolean().optional(),
});

export const settingsPatchSchema = z.object({
    autopilot: z.boolean().optional(),
    auto_merge: z.boolean().optional(),
    session_max_age_min: z.number().finite().nonnegative().optional(),
    fallbacks: z.array(z.object({ runner: z.string(), model: z.string() })).optional(),
    agents: z.record(z.object({ runner: z.string().optional(), model: z.string().optional() })).optional(),
    policy: z.record(z.string(), z.array(z.string().trim().min(1, 'stage names must not be empty'))).optional(),
});

export const agentReassignSchema = z.object({
    to: z.string().trim().min(1, 'to is required'),
});

const isoDate = (label: string) =>
    z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, `${label} must be a date (YYYY-MM-DD)`)
        .refine((value) => {
            const parsed = new Date(`${value}T00:00:00Z`);
            return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
        }, `${label} is not a valid date`);

export const costQuerySchema = z
    .object({
        project: z.string().trim().min(1, 'project must not be empty').optional(),
        by: z.enum(['agent', 'issue', 'project', 'model', 'month']).optional(),
        from: isoDate('from').optional(),
        to: isoDate('to').optional(),
    })
    .refine((value) => !value.from || !value.to || value.from <= value.to, {
        message: 'from must not be after to',
        path: ['from'],
    });

const budgetScope = z.enum(['agent', 'project', 'portfolio']);

export const budgetCreateSchema = z.object({
    scope: budgetScope,
    target: z.string().trim().min(1, 'target is required'),
    monthlyCapUsd: z.number().finite().positive('monthlyCapUsd must be positive'),
    enabled: z.boolean().optional(),
});

export const budgetPatchSchema = z
    .object({
        monthlyCapUsd: z.number().finite().positive('monthlyCapUsd must be positive').optional(),
        enabled: z.boolean().optional(),
    })
    .refine((value) => value.monthlyCapUsd !== undefined || value.enabled !== undefined, {
        message: 'a monthlyCapUsd or enabled change is required',
    });

export const approvalDecideSchema = z.object({
    decision: z.enum(['approve', 'reject', 'revise']),
    note: z.string().max(10_000).optional(),
});

export const portfolioCreateSchema = z.object({
    name: z.string().trim().min(1, 'name is required').max(120, 'name is too long'),
    description: z.string().max(5000, 'description is too long').optional(),
    missionTitle: z.string().trim().min(1, 'missionTitle must not be empty').optional(),
    missionBody: z.string().max(20000, 'missionBody is too long').optional(),
});

export const portfolioPatchSchema = z
    .object({
        name: z.string().trim().min(1, 'name is required').max(120, 'name is too long').optional(),
        description: z.string().max(5000, 'description is too long').optional(),
        missionTitle: z.string().trim().min(1, 'missionTitle must not be empty').optional(),
        missionBody: z.string().max(20000, 'missionBody is too long').optional(),
    })
    .refine(
        (value) =>
            value.name !== undefined ||
            value.description !== undefined ||
            value.missionTitle !== undefined ||
            value.missionBody !== undefined,
        { message: 'a name, description or mission change is required' }
    );

export const portfolioProjectsSchema = z.object({
    projects: z.array(z.string().trim().min(1, 'project names must not be empty')),
});

export const secretSetSchema = z.object({
    name: z.string().trim().min(1, 'name is required').max(128, 'name is too long'),
    value: z.string().min(1, 'value is required').max(65536, 'value is too long'),
});

export const secretValueSchema = z.object({
    value: z.string().min(1, 'value is required').max(65536, 'value is too long'),
});

export const orgQuerySchema = z.object({
    project: z.string().trim().min(1, 'project must not be empty').optional(),
    portfolio: z.string().trim().min(1, 'portfolio must not be empty').optional(),
});

export const searchQuerySchema = z.object({
    q: z.string().max(500, 'query is too long').optional(),
    limit: z.coerce
        .number()
        .int('limit must be an integer')
        .min(1, 'limit must be 1-50')
        .max(50, 'limit must be 1-50')
        .optional(),
    kinds: z.string().optional(),
});
