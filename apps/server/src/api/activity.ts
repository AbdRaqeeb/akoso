import type { Run } from '@alakoso/core';
import type { Context } from 'hono';
import { serverErrorResponse, successResponse } from '../lib/response';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';

export function activityHttpService(server: Server) {
    function registerActivityRoutes(router: Router) {
        router.get('/activity', list);
    }

    function list(context: Context) {
        try {
            const q = context.req.query();
            const limit = Math.min(Math.max(Number(q.limit ?? 300) || 300, 1), 1000);
            const runs = server.services.run.list({ project: q.project, limit: 1000 });
            const tone = (run: Run): 'good' | 'bad' | 'warn' | 'info' => {
                if (['merged', 'passed'].includes(run.state)) return 'good';
                if (['failed', 'needs-human'].includes(run.state)) return 'bad';
                if (run.state === 'merging' || /conflict|integration/.test(String(run.step ?? ''))) return 'warn';
                return 'info';
            };
            const label = (run: Run): string => {
                const step = run.step ? ` · ${run.step}` : '';
                const error = run.data.error ? ` — ${String(run.data.error).split('\n')[0]?.slice(0, 200)}` : '';
                return `${run.state}${step}${error}`;
            };
            const events = runs
                .map((run) => ({
                    ts: run.updatedAt,
                    project: run.project,
                    task: run.task,
                    tone: tone(run),
                    text: label(run),
                }))
                .sort((a, b) => b.ts.localeCompare(a.ts))
                .slice(0, limit);
            return successResponse(context, HttpStatusCode.Ok, 'Activity read', { events });
        } catch (error) {
            return serverErrorResponse(context, '[ActivityHttpService][List]', error);
        }
    }

    return { registerActivityRoutes };
}
