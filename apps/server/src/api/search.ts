/** Search HTTP route (T34): FTS5 search across issues, runs, comments and visible agents. */

import { SEARCH_KINDS, type SearchKind } from '@akoso/core';
import type { Context } from 'hono';
import { errorResponse, serverErrorResponse, successResponse } from '../lib/response';
import { searchQuerySchema } from '../lib/validations';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { currentUser } from './context';

export function searchHttpService(server: Server) {
    function registerSearchRoutes(router: Router) {
        router.get('/search', search);
    }

    function search(context: Context) {
        try {
            const user = currentUser(context);
            const parsed = searchQuerySchema.safeParse(context.req.query());
            if (!parsed.success) {
                return errorResponse(
                    context,
                    HttpStatusCode.BadRequest,
                    parsed.error.issues[0]?.message ?? 'invalid search query'
                );
            }
            let kinds: SearchKind[] | undefined;
            if (parsed.data.kinds !== undefined && parsed.data.kinds.trim() !== '') {
                const raw = parsed.data.kinds
                    .split(',')
                    .map((value) => value.trim())
                    .filter(Boolean);
                for (const kind of raw) {
                    if (!(SEARCH_KINDS as readonly string[]).includes(kind)) {
                        return errorResponse(
                            context,
                            HttpStatusCode.BadRequest,
                            `kinds must be a comma list of: ${SEARCH_KINDS.join(', ')}`
                        );
                    }
                }
                kinds = raw as SearchKind[];
            }
            const visible = server.access.visibleProjects(user);
            const data = server.services.search.search(parsed.data.q ?? '', {
                projects: visible,
                ...(parsed.data.limit !== undefined ? { limit: parsed.data.limit } : {}),
                ...(kinds ? { kinds } : {}),
            });
            return successResponse(context, HttpStatusCode.Ok, 'Search results', data);
        } catch (error) {
            return serverErrorResponse(context, '[SearchHttpService][Search]', error);
        }
    }

    return { registerSearchRoutes };
}
