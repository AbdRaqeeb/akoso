import { z } from 'zod';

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
    blockedReason: z.string().nullable().optional(),
    blockedAt: z.string().nullable().optional(),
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
        'open',
    ]),
    note: z.string().optional(),
    message: z.string().optional(),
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

export const agentPatchSchema = z.object({
    paused: z.boolean(),
});

export const settingsPatchSchema = z.object({
    autopilot: z.boolean().optional(),
    auto_merge: z.boolean().optional(),
    fallbacks: z.array(z.object({ runner: z.string(), model: z.string() })).optional(),
    agents: z.record(z.object({ runner: z.string().optional(), model: z.string().optional() })).optional(),
});
