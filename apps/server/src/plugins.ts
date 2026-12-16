/**
 * Mount each registered plugin's routes on a Hono sub-router under
 * `/api/plugins/<id>/`. The main app's auth middleware wraps `/api/*`, so
 * plugin routes still require a signed-in user unless the handler chooses
 * how to use the server/access context it receives.
 */

import { isSafePluginId, type PluginRouter, type PluginServer } from '@akoso/plugin-sdk';
import { logger } from '@akoso/shared';
import { Hono } from 'hono';
import type { Router, Server } from './types';

export function mountPluginRoutes(router: Router, server: Server): void {
    for (const entry of server.registry.pluginRoutes()) {
        const id = entry.id;
        if (!isSafePluginId(id)) {
            logger.error({ plugin: id }, 'plugin routes skipped: invalid plugin id');
            continue;
        }
        try {
            const sub = new Hono();
            const result = entry.routes(sub as unknown as PluginRouter, server as unknown as PluginServer) as unknown;
            if (
                result &&
                (typeof result === 'object' || typeof result === 'function') &&
                typeof (result as { then?: unknown }).then === 'function'
            ) {
                void Promise.resolve(result).catch((error) => {
                    logger.error({ plugin: id, err: error }, 'plugin route registration failed');
                });
            }
            router.route(`/plugins/${id}`, sub);
        } catch (error) {
            logger.error({ plugin: id, err: error }, 'plugin routes failed to register');
        }
    }
}
