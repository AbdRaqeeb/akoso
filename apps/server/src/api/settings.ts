import { commitConfig, getProject, loadProject, setConfigKey, updateAgents } from '@akoso/config';
import type { Context } from 'hono';
import { bad, errorResponse, serverErrorResponse, successResponse } from '../lib/response';
import { settingsPatchSchema } from '../lib/validations';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { currentUser, displayName } from './context';

export function settingsHttpService(server: Server) {
    function registerSettingsRoutes(router: Router) {
        router.get('/settings', get);
        router.patch('/projects/:project/settings', patch);
    }

    function payload(name: string, repoPath: string) {
        const cfg = loadProject(repoPath);
        return {
            project: name,
            agents: cfg.agents,
            limits: {
                autopilot: cfg.limits.autopilot,
                auto_merge: cfg.limits.auto_merge,
                session_max_age_min: cfg.limits.session_max_age_min,
            },
            fallbacks: cfg.fallbacks,
            policy: cfg.policy,
            runners: [...server.registry.runners.keys()],
        };
    }

    function get(context: Context) {
        try {
            const name = context.req.query('project') ?? '';
            if (!name) throw bad('project is required');
            server.access.assertCan(currentUser(context), name, 'settings');
            const row = getProject(server.db, name);
            if (!row) throw bad(`unknown project: ${name}`, HttpStatusCode.NotFound);
            return successResponse(context, HttpStatusCode.Ok, 'Settings read', payload(name, row.path));
        } catch (error) {
            return serverErrorResponse(context, '[SettingsHttpService][Get]', error);
        }
    }

    async function patch(context: Context) {
        try {
            const name = context.req.param('project') ?? '';
            server.access.assertCan(currentUser(context), name, 'settings');
            const row = getProject(server.db, name);
            if (!row) throw bad(`unknown project: ${name}`, HttpStatusCode.NotFound);
            const parsed = settingsPatchSchema.safeParse(await context.req.json());
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid body'
                );
            }
            const input = parsed.data;
            const who = displayName(currentUser(context));
            const base = {
                history: server.services.configHistory,
                actor: who,
                project: row.name,
            };
            if (input.autopilot !== undefined)
                setConfigKey(row.path, 'limits.autopilot', input.autopilot, {
                    ...base,
                    action: 'set limits.autopilot',
                });
            if (input.auto_merge !== undefined)
                setConfigKey(row.path, 'limits.auto_merge', input.auto_merge, {
                    ...base,
                    action: 'set limits.auto_merge',
                });
            if (input.session_max_age_min !== undefined)
                setConfigKey(row.path, 'limits.session_max_age_min', input.session_max_age_min, {
                    ...base,
                    action: 'set limits.session_max_age_min',
                });
            if (input.fallbacks !== undefined)
                setConfigKey(row.path, 'fallbacks', input.fallbacks, { ...base, action: 'set fallbacks' });
            if (input.policy !== undefined)
                setConfigKey(row.path, 'policy', input.policy, { ...base, action: 'set policy' });
            if (input.agents !== undefined) {
                const updates: Record<string, { runner?: string; model?: string }> = {};
                for (const [role, value] of Object.entries(input.agents)) {
                    updates[role] = { runner: value.runner, model: value.model };
                }
                updateAgents(row.path, updates, [...server.registry.runners.keys()], {
                    ...base,
                    action: 'update agents',
                });
            }
            commitConfig(row.path);
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Settings saved', payload(name, row.path));
        } catch (error) {
            return serverErrorResponse(context, '[SettingsHttpService][Patch]', error);
        }
    }

    return { registerSettingsRoutes };
}
