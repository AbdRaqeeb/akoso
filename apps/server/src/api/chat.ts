/** Project chat HTTP routes: read the transcript, send a message, start a new session. */

import { getProject, loadProject, type ResolvedProject } from '@akoso/config';
import type { AccessAction } from '@akoso/core';
import type { Context } from 'hono';
import { bad, errorResponse, serverErrorResponse, successResponse } from '../lib/response';
import { chatMessageSchema } from '../lib/validations';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { actorId, currentUser, displayName } from './context';

export function chatHttpService(server: Server) {
    function registerChatRoutes(router: Router) {
        router.get('/projects/:project/chat', get);
        router.post('/projects/:project/chat', send);
        router.delete('/projects/:project/chat', reset);
    }

    function projectFor(context: Context, action: AccessAction): ResolvedProject {
        const name = context.req.param('project') ?? '';
        server.access.assertCan(currentUser(context), name, action);
        const row = getProject(server.db, name);
        if (!row) throw bad(`unknown project: ${name}`, HttpStatusCode.NotFound);
        return loadProject(row.path);
    }

    async function body(context: Context): Promise<unknown> {
        try {
            return await context.req.json();
        } catch {
            throw bad('the request body must be JSON');
        }
    }

    function get(context: Context) {
        try {
            const project = projectFor(context, 'view');
            const data = server.chat.get(project);
            return successResponse(context, HttpStatusCode.Ok, 'Chat loaded', data);
        } catch (error) {
            return serverErrorResponse(context, '[ChatHttpService][Get]', error);
        }
    }

    async function send(context: Context) {
        try {
            const project = projectFor(context, 'comment');
            const parsed = chatMessageSchema.safeParse(await body(context));
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid body'
                );
            }
            const user = currentUser(context);
            const actor = actorId(server, context);
            const author = displayName(user);
            const data = server.chat.send(project, parsed.data.message, { author, authorUserId: actor });
            if (actor) {
                const preview = data.message.text.replace(/\s+/g, ' ').slice(0, 120);
                server.repo.activity.create({
                    project: project.project,
                    actor,
                    kind: 'chat.sent',
                    message: `${author}: ${preview}`,
                    data: { messageId: data.message.id },
                });
            }
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Accepted, 'Message sent', data);
        } catch (error) {
            return serverErrorResponse(context, '[ChatHttpService][Send]', error);
        }
    }

    function reset(context: Context) {
        try {
            const project = projectFor(context, 'comment');
            const actor = actorId(server, context);
            const data = server.chat.reset(project);
            if (actor) {
                server.repo.activity.create({
                    project: project.project,
                    actor,
                    kind: 'chat.reset',
                    message: `${displayName(currentUser(context))} started a new chat`,
                });
            }
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'New chat started', data);
        } catch (error) {
            return serverErrorResponse(context, '[ChatHttpService][Reset]', error);
        }
    }

    return { registerChatRoutes };
}
