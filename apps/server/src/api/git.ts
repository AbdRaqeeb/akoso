import { getProject } from '@akoso/config';
import { detail as gitDetail, inventory as gitInventory } from '@akoso/git';
import type { Context } from 'hono';
import { bad, serverErrorResponse, successResponse } from '../lib/response';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { currentUser } from './context';

export function gitHttpService(server: Server) {
    function registerGitRoutes(router: Router) {
        router.get('/git', status);
    }

    function status(context: Context) {
        try {
            const name = context.req.query('project') ?? '';
            if (!name) throw bad('project is required');
            server.access.assertCan(currentUser(context), name, 'view');
            const row = getProject(server.db, name);
            if (!row) throw bad(`unknown project: ${name}`, HttpStatusCode.NotFound);
            const data = { project: name, git: gitDetail(row.path), ...gitInventory(row.path) };
            return successResponse(context, HttpStatusCode.Ok, 'Git status', data);
        } catch (error) {
            return serverErrorResponse(context, '[GitHttpService][Status]', error);
        }
    }

    return { registerGitRoutes };
}
