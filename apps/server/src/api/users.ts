/** Admin HTTP routes: users, invitations, password resets and API keys. */

import { isInstanceAdmin } from '@akoso/core';
import { appError } from '@akoso/shared';
import type { Context } from 'hono';
import { serverErrorResponse, successResponse } from '../lib/response';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { currentUser } from './context';

async function jsonBody<T>(context: Context): Promise<T> {
    try {
        return (await context.req.json()) as T;
    } catch {
        throw appError('auth/invalid', 'the request body must be JSON');
    }
}

export function usersHttpService(server: Server) {
    function registerUserRoutes(router: Router) {
        router.get('/users', listUsers);
        router.post('/users', createInvite);
        router.get('/users/invites', listInvites);
        router.post('/users/invites', createInvite);
        router.post('/users/reset-password', resetByEmail);
        router.delete('/users/:id', removeUser);
        router.post('/users/:id/reset-password', resetById);

        router.get('/invites', listInvites);
        router.post('/invites', createInvite);
        router.get('/invites/:token', inviteInfo);
        router.post('/invites/:token/accept', acceptInvite);

        router.get('/password-reset/:token', resetInfo);
        router.post('/password-reset/:token', consumeReset);
        router.get('/reset-password/:token', resetInfo);
        router.post('/reset-password/:token', consumeReset);
        router.get('/reset/:token', resetInfo);
        router.post('/reset/:token', consumeReset);

        router.get('/keys', listKeys);
        router.post('/keys', createKey);
        router.delete('/keys/:id', revokeKey);
    }

    function requireAdmin(context: Context) {
        const user = currentUser(context);
        if (!isInstanceAdmin(user)) {
            throw appError('auth/forbidden', 'only an instance admin can manage users and keys');
        }
        return user;
    }

    function listUsers(context: Context) {
        try {
            requireAdmin(context);
            return successResponse(context, HttpStatusCode.Ok, 'Users listed', server.authAdmin.users());
        } catch (error) {
            return serverErrorResponse(context, '[UsersHttpService][List]', error);
        }
    }

    function listInvites(context: Context) {
        try {
            requireAdmin(context);
            return successResponse(context, HttpStatusCode.Ok, 'Invites listed', server.authAdmin.pendingInvites());
        } catch (error) {
            return serverErrorResponse(context, '[UsersHttpService][ListInvites]', error);
        }
    }

    async function createInvite(context: Context) {
        try {
            requireAdmin(context);
            const body = await jsonBody<{ email?: unknown; name?: unknown; admin?: unknown }>(context);
            if (typeof body.email !== 'string') throw appError('auth/invalid', 'email is required');
            const invite = await server.authAdmin.createInvite({
                email: body.email,
                name: typeof body.name === 'string' ? body.name : undefined,
                admin: Boolean(body.admin),
            });
            return successResponse(context, HttpStatusCode.Created, 'Invite created', invite);
        } catch (error) {
            return serverErrorResponse(context, '[UsersHttpService][CreateInvite]', error);
        }
    }

    async function removeUser(context: Context) {
        try {
            requireAdmin(context);
            const key = context.req.param('id') ?? '';
            const target = server.authAdmin.user(key) ?? server.authAdmin.userByEmail(key);
            if (!target) throw appError('auth/not-found', `no user ${key}`);
            if (target.id === currentUser(context).id) throw appError('auth/conflict', 'you cannot remove yourself');
            await server.authAdmin.removeUser(target.id);
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'User removed', { removed: true });
        } catch (error) {
            return serverErrorResponse(context, '[UsersHttpService][RemoveUser]', error);
        }
    }

    async function resetByEmail(context: Context) {
        try {
            requireAdmin(context);
            const body = await jsonBody<{ email?: unknown }>(context);
            if (typeof body.email !== 'string') throw appError('auth/invalid', 'email is required');
            const link = await server.authAdmin.createPasswordResetToken(body.email);
            return successResponse(context, HttpStatusCode.Ok, 'Password reset link created', link);
        } catch (error) {
            return serverErrorResponse(context, '[UsersHttpService][ResetByEmail]', error);
        }
    }

    async function resetById(context: Context) {
        try {
            requireAdmin(context);
            const key = context.req.param('id') ?? '';
            const user = server.authAdmin.user(key) ?? server.authAdmin.userByEmail(key);
            if (!user) throw appError('auth/not-found', `no user ${key}`);
            const link = await server.authAdmin.createPasswordResetToken(user.email);
            return successResponse(context, HttpStatusCode.Ok, 'Password reset link created', link);
        } catch (error) {
            return serverErrorResponse(context, '[UsersHttpService][ResetById]', error);
        }
    }

    async function inviteInfo(context: Context) {
        try {
            const info = await server.authAdmin.inviteInfo(context.req.param('token') ?? '');
            if (!info) throw appError('auth/not-found', 'this invite link is invalid or has expired');
            return successResponse(context, HttpStatusCode.Ok, 'Invite found', info);
        } catch (error) {
            return serverErrorResponse(context, '[UsersHttpService][InviteInfo]', error);
        }
    }

    async function acceptInvite(context: Context) {
        try {
            const body = await jsonBody<{ name?: unknown; password?: unknown }>(context);
            if (typeof body.password !== 'string') throw appError('auth/invalid', 'password is required');
            const user = await server.authAdmin.acceptInvite({
                token: context.req.param('token') ?? '',
                name: typeof body.name === 'string' ? body.name : undefined,
                password: body.password,
            });
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Created, 'Invite accepted', user);
        } catch (error) {
            return serverErrorResponse(context, '[UsersHttpService][AcceptInvite]', error);
        }
    }

    async function resetInfo(context: Context) {
        try {
            const info = await server.authAdmin.resetTokenInfo(context.req.param('token') ?? '');
            if (!info) throw appError('auth/not-found', 'this reset link is invalid or has expired');
            return successResponse(context, HttpStatusCode.Ok, 'Reset link found', info);
        } catch (error) {
            return serverErrorResponse(context, '[UsersHttpService][ResetInfo]', error);
        }
    }

    async function consumeReset(context: Context) {
        try {
            const body = await jsonBody<{ password?: unknown; newPassword?: unknown }>(context);
            const password = typeof body.password === 'string' ? body.password : body.newPassword;
            if (typeof password !== 'string') throw appError('auth/invalid', 'password is required');
            const user = await server.authAdmin.consumePasswordResetToken(context.req.param('token') ?? '', password);
            server.feed.check(true);
            return successResponse(context, HttpStatusCode.Ok, 'Password updated', user);
        } catch (error) {
            return serverErrorResponse(context, '[UsersHttpService][ConsumeReset]', error);
        }
    }

    function listKeys(context: Context) {
        try {
            requireAdmin(context);
            return successResponse(context, HttpStatusCode.Ok, 'API keys listed', server.authAdmin.listApiKeys());
        } catch (error) {
            return serverErrorResponse(context, '[UsersHttpService][ListKeys]', error);
        }
    }

    async function createKey(context: Context) {
        try {
            requireAdmin(context);
            let body: { name?: unknown } = {};
            try {
                const text = await context.req.text();
                if (text.trim()) body = JSON.parse(text) as { name?: unknown };
            } catch {
                throw appError('auth/invalid', 'the request body must be JSON');
            }
            const key = await server.authAdmin.createApiKey({
                name: typeof body.name === 'string' ? body.name : undefined,
            });
            return successResponse(context, HttpStatusCode.Created, 'API key created', key);
        } catch (error) {
            return serverErrorResponse(context, '[UsersHttpService][CreateKey]', error);
        }
    }

    async function revokeKey(context: Context) {
        try {
            requireAdmin(context);
            await server.authAdmin.revokeApiKey(context.req.param('id') ?? '');
            return successResponse(context, HttpStatusCode.Ok, 'API key revoked', { revoked: true });
        } catch (error) {
            return serverErrorResponse(context, '[UsersHttpService][RevokeKey]', error);
        }
    }

    return { registerUserRoutes };
}
