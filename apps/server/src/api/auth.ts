/** Auth HTTP routes: better-auth at /api/auth/*, current user, logout and setup. */

import { appError, isAppError, logger } from '@akoso/shared';
import type { Context } from 'hono';
import { deleteCookie } from 'hono/cookie';
import { serverErrorResponse, successResponse } from '../lib/response';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { currentUser } from './context';
import { requestIsLoopback } from './middlewares/auth';

export function authHttpService(server: Server) {
    function registerAuthRoutes(router: Router) {
        router.get('/auth/me', me);
        router.get('/auth/session', me);
        router.post('/auth/logout', logout);
        router.get('/auth/setup', setupStatus);
        router.post('/auth/setup', setup);
        router.all('/auth/*', (c) => server.auth.handler(c.req.raw));

        router.get('/me', me);
        router.patch('/me', updateProfile);
        router.post('/me/password', changePassword);
        router.get('/session', me);
        router.post('/logout', logout);
        router.get('/setup', setupStatus);
        router.get('/setup/status', setupStatus);
        router.post('/setup', setup);
    }

    function me(context: Context) {
        try {
            const user = currentUser(context);
            return successResponse(context, HttpStatusCode.Ok, 'Current user', {
                id: user.id,
                name: user.name ?? '',
                email: user.email ?? '',
                role: user.role ?? 'user',
            });
        } catch (error) {
            return serverErrorResponse(context, '[AuthHttpService][Me]', error);
        }
    }

    async function readJson<T>(context: Context): Promise<T> {
        try {
            return (await context.req.json()) as T;
        } catch {
            throw appError('auth/invalid', 'the request body must be JSON');
        }
    }

    /** Your own account: a legacy-token session has no real user to change. */
    function realUser(context: Context) {
        const user = currentUser(context);
        if (!server.authAdmin.user(user.id)) {
            throw appError('auth/invalid', 'finish setup first: there is no user account to change');
        }
        return user;
    }

    async function updateProfile(context: Context) {
        try {
            const user = realUser(context);
            const body = await readJson<{ name?: unknown }>(context);
            const updated = await server.authAdmin.updateProfile(user.id, {
                name: typeof body.name === 'string' ? body.name : '',
            });
            logger.info({ user: user.id }, 'profile updated');
            return successResponse(context, HttpStatusCode.Ok, 'Profile updated', updated);
        } catch (error) {
            return serverErrorResponse(context, '[AuthHttpService][UpdateProfile]', error);
        }
    }

    async function changePassword(context: Context) {
        try {
            const user = realUser(context);
            const body = await readJson<{ currentPassword?: unknown; newPassword?: unknown }>(context);
            await server.authAdmin.changePassword(
                user.id,
                {
                    currentPassword: typeof body.currentPassword === 'string' ? body.currentPassword : '',
                    newPassword: typeof body.newPassword === 'string' ? body.newPassword : '',
                },
                context.req.raw.headers
            );
            logger.info({ user: user.id }, 'password changed');
            return successResponse(context, HttpStatusCode.Ok, 'Password changed', { ok: true });
        } catch (error) {
            if (isAppError(error) && error.code === 'auth/forbidden') await Bun.sleep(1000); // slow down guessing
            return serverErrorResponse(context, '[AuthHttpService][ChangePassword]', error);
        }
    }

    async function logout(context: Context) {
        try {
            try {
                await server.auth.auth.api.signOut({ headers: context.req.raw.headers });
            } catch {
                /* no session to sign out */
            }
            deleteCookie(context, server.auth.cookieName, { path: '/' });
            return successResponse(context, HttpStatusCode.Ok, 'Signed out', { ok: true });
        } catch (error) {
            return serverErrorResponse(context, '[AuthHttpService][Logout]', error);
        }
    }

    function setupStatus(context: Context) {
        try {
            const loopback = requestIsLoopback(context);
            const data = server.authAdmin.setupStatus({ loopback });
            return successResponse(context, HttpStatusCode.Ok, 'Setup status', data);
        } catch (error) {
            return serverErrorResponse(context, '[AuthHttpService][SetupStatus]', error);
        }
    }

    async function setup(context: Context) {
        try {
            let body: { name?: unknown; email?: unknown; password?: unknown; code?: unknown };
            try {
                body = (await context.req.json()) as typeof body;
            } catch {
                throw appError('auth/invalid', 'the request body must be JSON');
            }
            if (typeof body.name !== 'string' || typeof body.email !== 'string' || typeof body.password !== 'string') {
                throw appError('auth/invalid', 'name, email and password are required');
            }
            const loopback = requestIsLoopback(context);
            const user = await server.authAdmin.setup(
                {
                    name: body.name,
                    email: body.email,
                    password: body.password,
                    code: typeof body.code === 'string' ? body.code : undefined,
                },
                { loopback }
            );
            logger.info({ user: user.id, email: user.email }, 'initial admin created');
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Created, 'Setup complete', user);
        } catch (error) {
            return serverErrorResponse(context, '[AuthHttpService][Setup]', error);
        }
    }

    return { registerAuthRoutes };
}
