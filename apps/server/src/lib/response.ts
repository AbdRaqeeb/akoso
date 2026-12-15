/** JSON response helpers. Every body is `{ message, data }`. */

import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { HttpStatusCode } from '../types/enums';

export function successResponse(context: Context, statusCode: HttpStatusCode, message: string, data?: unknown) {
    context.status(statusCode);
    return context.json({ message, data });
}

export function errorResponse(context: Context, statusCode: HttpStatusCode, message: string) {
    context.status(statusCode);
    return context.json({ message, data: null });
}

/** Throw this to fail a request; `createApplication` maps it to `{ message, data }`. */
export function bad(message: string, statusCode: HttpStatusCode = 400): HTTPException {
    return new HTTPException(statusCode, { message });
}

export function serverErrorResponse(context: Context, source: string, error: unknown): Response {
    console.error(`[${source}]`, error);
    context.status(500);
    return context.json({ message: 'internal error', data: null });
}
