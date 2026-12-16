import { type AppError, appError, isAppError } from '@akoso/shared';

/** A pipeline refusal the person can act on. `extra.kind` carries an agent failure kind. */
export function pipelineError(message: string, kind?: string): AppError {
    return appError('pipeline/failed', message, kind === undefined ? undefined : { kind });
}

export function pipelineErrorKind(error: unknown): string | undefined {
    if (!isAppError(error, 'pipeline/failed')) return undefined;
    const extra = error.extra as { kind?: unknown } | undefined;
    return typeof extra?.kind === 'string' ? extra.kind : undefined;
}

export function isPipelineError(error: unknown): error is AppError {
    return isAppError(error, 'pipeline/failed');
}
