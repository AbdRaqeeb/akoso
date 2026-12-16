/** Named agents HTTP routes: list/show synced project agents and pause/resume one. */

import { getProject } from '@akoso/config';
import type { AgentProject } from '@akoso/core';
import type { Context } from 'hono';
import { bad, errorResponse, serverErrorResponse, successResponse } from '../lib/response';
import { agentPatchSchema } from '../lib/validations';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { currentUser } from './context';

export function agentsHttpService(server: Server) {
    function registerAgentRoutes(router: Router) {
        router.get('/projects/:project/agents', list);
        router.get('/projects/:project/agents/:name', get);
        router.patch('/projects/:project/agents/:name', patch);
    }

    function projectOf(context: Context, action: 'view' | 'settings'): AgentProject {
        const name = context.req.param('project') ?? '';
        server.access.assertCan(currentUser(context), name, action);
        const row = getProject(server.db, name);
        if (!row) throw bad(`unknown project: ${name}`, HttpStatusCode.NotFound);
        return { name: row.name, path: row.path };
    }

    function list(context: Context) {
        try {
            const project = projectOf(context, 'view');
            const agents = server.services.agents.list(project);
            return successResponse(context, HttpStatusCode.Ok, 'Agents listed', agents);
        } catch (error) {
            return serverErrorResponse(context, '[AgentsHttpService][List]', error);
        }
    }

    function get(context: Context) {
        try {
            const project = projectOf(context, 'view');
            const agent = server.services.agents.get(project, context.req.param('name') ?? '');
            if (!agent) throw bad(`no agent ${context.req.param('name')} in ${project.name}`, HttpStatusCode.NotFound);
            return successResponse(context, HttpStatusCode.Ok, 'Agent found', agent);
        } catch (error) {
            return serverErrorResponse(context, '[AgentsHttpService][Get]', error);
        }
    }

    async function patch(context: Context) {
        try {
            const project = projectOf(context, 'settings');
            let raw: unknown;
            try {
                raw = await context.req.json();
            } catch {
                throw bad('the request body must be JSON');
            }
            const parsed = agentPatchSchema.safeParse(raw);
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid body'
                );
            }
            const agent = server.services.agents.setPaused(
                project,
                context.req.param('name') ?? '',
                parsed.data.paused
            );
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, agent.paused ? 'Agent paused' : 'Agent resumed', agent);
        } catch (error) {
            return serverErrorResponse(context, '[AgentsHttpService][Patch]', error);
        }
    }

    return { registerAgentRoutes };
}
