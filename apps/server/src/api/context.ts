/** Request context helpers: the signed-in user and their attribution id. */

import type { AccessUser } from '@akoso/core';
import type { Context } from 'hono';
import type { Server } from '../types';
import { USER_KEY } from './middlewares/auth';

export function currentUser(context: Context): AccessUser {
    const user = context.get(USER_KEY) as AccessUser | undefined;
    if (!user) throw new Error('no authenticated user on this request');
    return user;
}

/** Real database user id, or null for the synthetic legacy-token actor. */
export function actorId(server: Server, context: Context): string | null {
    const user = currentUser(context);
    return server.access.user(user.id) ? user.id : null;
}

export function displayName(user: AccessUser): string {
    return user.name?.trim() || user.email?.trim() || 'user';
}
