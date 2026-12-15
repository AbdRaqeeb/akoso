import { logger } from '@alakoso/shared';
import type { Context, Next } from 'hono';

export { requestId } from 'hono/request-id';

/** Log method, path, status, duration and request id. No headers or bodies. */
export function logRequestMiddleware() {
    return async (context: Context, next: Next) => {
        const start = Date.now();
        const requestId = context.get('requestId');
        await next();
        logger.info(
            {
                requestId,
                method: context.req.method,
                path: context.req.path,
                status: context.res.status,
                duration: Date.now() - start,
            },
            'request'
        );
    };
}
