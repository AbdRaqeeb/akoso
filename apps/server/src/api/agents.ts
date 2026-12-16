/** Named agents HTTP routes: list/show synced agents and pause/resume/reassign/terminate controls. */

import { getProject } from '@akoso/config';
import type { AgentProject } from '@akoso/core';
import type { Context } from 'hono';
import { bad, errorResponse, serverErrorResponse, successResponse } from '../lib/response';
import { agentPatchSchema, agentReassignSchema } from '../lib/validations';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { actorId, currentUser, displayName } from './context';

export function agentsHttpService(server: Server) {
    function registerAgentRoutes(router: Router) {
        router.get('/projects/:project/agents', list);
        router.get('/projects/:project/agents/:name', get);
        router.patch('/projects/:project/agents/:name', patch);
        router.post('/projects/:project/agents/:name/pause', pause);
        router.post('/projects/:project/agents/:name/resume', resume);
        router.post('/projects/:project/agents/:name/reassign', reassign);
        router.post('/projects/:project/agents/:name/terminate', terminate);
    }

    function projectOf(context: Context, action: 'view' | 'settings'): AgentProject {
        const name = context.req.param('project') ?? '';
        server.access.assertCan(currentUser(context), name, action);
        const row = getProject(server.db, name);
        if (!row) throw bad(`unknown project: ${name}`, HttpStatusCode.NotFound);
        return { name: row.name, path: row.path };
    }

    function actorOf(context: Context): string {
        const user = currentUser(context);
        return actorId(server, context) ?? displayName(user);
    }

    async function jsonBody(context: Context): Promise<unknown> {
        try {
            return await context.req.json();
        } catch {
            throw bad('the request body must be JSON');
        }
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
            const parsed = agentPatchSchema.safeParse(await jsonBody(context));
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid body'
                );
            }
            const actor = actorOf(context);
            const name = context.req.param('name') ?? '';
            const agent = parsed.data.paused
                ? server.services.agents.pauseAgent(project, name, actor)
                : server.services.agents.resumeAgent(project, name, actor);
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, agent.paused ? 'Agent paused' : 'Agent resumed', agent);
        } catch (error) {
            return serverErrorResponse(context, '[AgentsHttpService][Patch]', error);
        }
    }

    function pause(context: Context) {
        try {
            const project = projectOf(context, 'settings');
            const agent = server.services.agents.pauseAgent(project, context.req.param('name') ?? '', actorOf(context));
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Agent paused', agent);
        } catch (error) {
            return serverErrorResponse(context, '[AgentsHttpService][Pause]', error);
        }
    }

    function resume(context: Context) {
        try {
            const project = projectOf(context, 'settings');
            const agent = server.services.agents.resumeAgent(
                project,
                context.req.param('name') ?? '',
                actorOf(context)
            );
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Agent resumed', agent);
        } catch (error) {
            return serverErrorResponse(context, '[AgentsHttpService][Resume]', error);
        }
    }

    async function reassign(context: Context) {
        try {
            const project = projectOf(context, 'settings');
            const parsed = agentReassignSchema.safeParse(await jsonBody(context));
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid body'
                );
            }
            const result = server.services.agents.reassignAgent(
                project,
                context.req.param('name') ?? '',
                parsed.data.to,
                actorOf(context)
            );
            server.feed.check(true);
            return successResponse(
                context,
                HttpStatusCode.Ok,
                `Reassigned ${result.count} open issue${result.count === 1 ? '' : 's'}`,
                result
            );
        } catch (error) {
            return serverErrorResponse(context, '[AgentsHttpService][Reassign]', error);
        }
    }

    function terminate(context: Context) {
        try {
            const project = projectOf(context, 'settings');
            const result = server.services.agents.terminateAgent(
                project,
                context.req.param('name') ?? '',
                actorOf(context)
            );
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Agent terminated', result);
        } catch (error) {
            return serverErrorResponse(context, '[AgentsHttpService][Terminate]', error);
        }
    }

    return { registerAgentRoutes };
}
