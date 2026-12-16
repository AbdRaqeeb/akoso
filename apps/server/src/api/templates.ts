/**
 * Template HTTP routes (T35): per-project export/import (settings permission,
 * hidden projects 404) and the global template library at `<config>/templates`
 * (any signed-in user may list/read; instance admins save; importing into a
 * project needs that project's settings and admin for agent-scope budgets).
 */

import { getProject } from '@akoso/config';
import {
    exportProjectTemplate,
    importProjectTemplate,
    isInstanceAdmin,
    listTemplateLibrary,
    type ProjectTemplate,
    parseProjectTemplate,
    readTemplateFromLibrary,
    saveTemplateToLibrary,
} from '@akoso/core';
import { appError } from '@akoso/shared';
import type { Context } from 'hono';
import { bad, serverErrorResponse, successResponse } from '../lib/response';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { currentUser, displayName } from './context';

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

export function templatesHttpService(server: Server) {
    function registerTemplateRoutes(router: Router) {
        router.get('/projects/:project/template', exportProject);
        router.post('/projects/:project/template/import', importProject);
        router.get('/templates', listLibrary);
        router.get('/templates/:name', getLibraryTemplate);
        router.post('/templates', saveLibraryTemplate);
        router.post('/templates/:name/import', importLibraryTemplate);
    }

    function projectRowFor(context: Context, name: string, action: 'settings') {
        server.access.assertCan(currentUser(context), name, action);
        const row = getProject(server.db, name);
        if (!row) throw bad(`unknown project: ${name}`, HttpStatusCode.NotFound);
        return row;
    }

    async function jsonBody(context: Context): Promise<unknown> {
        try {
            return await context.req.json();
        } catch {
            throw appError('template/invalid', 'the request body must be JSON');
        }
    }

    function assertAgentBudgetsAllowed(user: ReturnType<typeof currentUser>, template: ProjectTemplate): void {
        if (template.budgets.some((budget) => budget.scope === 'agent') && !isInstanceAdmin(user)) {
            throw appError(
                'access/forbidden',
                'only an instance admin can import agent budgets; remove them from the template or ask an admin'
            );
        }
    }

    function exportProject(context: Context) {
        try {
            const name = context.req.param('project') ?? '';
            const row = projectRowFor(context, name, 'settings');
            const template = exportProjectTemplate({
                db: server.db,
                project: { name: row.name, path: row.path },
            });
            return successResponse(context, HttpStatusCode.Ok, 'Template exported', template);
        } catch (error) {
            return serverErrorResponse(context, '[TemplatesHttpService][Export]', error);
        }
    }

    async function importProject(context: Context) {
        try {
            const user = currentUser(context);
            const name = context.req.param('project') ?? '';
            const row = projectRowFor(context, name, 'settings');
            const body = await jsonBody(context);
            const raw = isRecord(body) && body.template !== undefined ? body.template : body;
            const template = parseProjectTemplate(raw);
            assertAgentBudgetsAllowed(user, template);
            const who = displayName(user);
            const result = importProjectTemplate({
                db: server.db,
                project: { name: row.name, path: row.path },
                template,
                history: server.services.configHistory,
                actor: who,
                action: 'import template',
                message: `imported template into ${row.name}`,
            });
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Template imported', result);
        } catch (error) {
            return serverErrorResponse(context, '[TemplatesHttpService][Import]', error);
        }
    }

    function listLibrary(context: Context) {
        try {
            currentUser(context);
            const templates = listTemplateLibrary();
            return successResponse(context, HttpStatusCode.Ok, 'Templates listed', templates);
        } catch (error) {
            return serverErrorResponse(context, '[TemplatesHttpService][ListLibrary]', error);
        }
    }

    function getLibraryTemplate(context: Context) {
        try {
            currentUser(context);
            const name = context.req.param('name') ?? '';
            const template = readTemplateFromLibrary(name);
            return successResponse(context, HttpStatusCode.Ok, 'Template found', template);
        } catch (error) {
            return serverErrorResponse(context, '[TemplatesHttpService][GetLibrary]', error);
        }
    }

    async function saveLibraryTemplate(context: Context) {
        try {
            const user = currentUser(context);
            if (!isInstanceAdmin(user)) {
                throw appError('access/forbidden', 'only an instance admin can save templates to the library');
            }
            const body = await jsonBody(context);
            if (!isRecord(body)) throw appError('template/invalid', 'body must be a JSON object');
            const rawName = body.name;
            if (typeof rawName !== 'string' || !rawName.trim()) {
                throw appError('template/invalid', 'name is required');
            }
            let template: ProjectTemplate;
            if (body.template !== undefined) {
                template = parseProjectTemplate(body.template);
            } else if (typeof body.project === 'string' && body.project.trim()) {
                const row = projectRowFor(context, body.project.trim(), 'settings');
                template = exportProjectTemplate({
                    db: server.db,
                    project: { name: row.name, path: row.path },
                });
            } else {
                throw appError('template/invalid', 'body needs a template or project');
            }
            const saved = saveTemplateToLibrary(rawName, template);
            server.repo.activity.create({
                project: null,
                actor: displayName(user),
                kind: 'template.saved',
                message: `saved template "${saved.name}" to the library`,
                data: { name: saved.name, counts: saved.counts },
            });
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Created, 'Template saved', saved);
        } catch (error) {
            return serverErrorResponse(context, '[TemplatesHttpService][SaveLibrary]', error);
        }
    }

    async function importLibraryTemplate(context: Context) {
        try {
            const user = currentUser(context);
            const name = context.req.param('name') ?? '';
            const body = await jsonBody(context);
            if (!isRecord(body) || typeof body.project !== 'string' || !body.project.trim()) {
                throw appError('template/invalid', 'project is required');
            }
            const row = projectRowFor(context, body.project.trim(), 'settings');
            const template = readTemplateFromLibrary(name);
            assertAgentBudgetsAllowed(user, template);
            const who = displayName(user);
            const result = importProjectTemplate({
                db: server.db,
                project: { name: row.name, path: row.path },
                template,
                history: server.services.configHistory,
                actor: who,
                action: `import template ${name}`,
                message: `imported template "${name}" into ${row.name}`,
            });
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Template imported', result);
        } catch (error) {
            return serverErrorResponse(context, '[TemplatesHttpService][ImportLibrary]', error);
        }
    }

    return { registerTemplateRoutes };
}
