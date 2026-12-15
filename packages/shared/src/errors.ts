/** App errors: a plain Error carrying a machine-readable `code`. */

export interface AppError extends Error {
    code: string;
    extra?: unknown;
}

/** Make an error with a stable code (issue/not-found, pipeline/failed, …). */
export function appError(code: string, message: string, extra?: unknown): AppError {
    const error = new Error(message) as AppError;
    error.name = 'AppError';
    error.code = code;
    if (extra !== undefined) error.extra = extra;
    return error;
}

/** True when `error` carries a code (optionally matching `code`). */
export function isAppError(error: unknown, code?: string): error is AppError {
    return (
        error instanceof Error &&
        typeof (error as AppError).code === 'string' &&
        (code === undefined || (error as AppError).code === code)
    );
}
