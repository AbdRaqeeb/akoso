/** JSON response helpers. Every body is `{ message, data }`. */

import { isAppError, logger } from '@akoso/shared';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { HttpStatusCode } from '../types';

const status = (code: HttpStatusCode) => code as ContentfulStatusCode;

/** Map an app error code to an HTTP status in one place. */
export function statusForCode(code: string): HttpStatusCode {
    if (code.endsWith('/not-found')) return HttpStatusCode.NotFound;
    if (code.endsWith('/conflict')) return HttpStatusCode.Conflict;
    if (code.endsWith('/forbidden')) return HttpStatusCode.Forbidden;
    if (code.endsWith('/disabled')) return HttpStatusCode.Conflict;
    if (code.endsWith('/invalid')) return HttpStatusCode.BadRequest;
    if (code.endsWith('/unauthorized')) return HttpStatusCode.Unauthorized;
    return HttpStatusCode.InternalServerError;
}

export function successResponse(context: Context, statusCode: HttpStatusCode, message: string, data?: unknown) {
    context.status(status(statusCode));
    return context.json({ message, data });
}

export function errorResponse(context: Context, statusCode: HttpStatusCode, message: string, data: unknown = null) {
    context.status(status(statusCode));
    return context.json({ message, data });
}

/** Throw this to fail a request; `createApplication` maps it to `{ message, data }`. */
export function bad(message: string, statusCode: HttpStatusCode = 400): HTTPException {
    return new HTTPException(status(statusCode), { message });
}

export function serverErrorResponse(context: Context, source: string, error: unknown): Response {
    // Expected failures (a `bad()` HTTPException or an appError) carry their own
    // status; let the application's onError handler map them.
    if (error instanceof HTTPException || isAppError(error)) throw error;
    logger.error({ source, err: error });
    context.status(status(HttpStatusCode.InternalServerError));
    return context.json({ message: 'internal error', data: null });
}
