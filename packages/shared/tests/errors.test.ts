import { describe, expect, test } from 'bun:test';
import { appError, isAppError, missingBashError } from '../src';

describe('app errors', () => {
    test('carry a stable code and optional extra data', () => {
        const error = appError('pipeline/failed', 'failed', { kind: 'quota' });
        expect(error).toBeInstanceOf(Error);
        expect(error.code).toBe('pipeline/failed');
        expect(error.extra).toEqual({ kind: 'quota' });
        expect(isAppError(error)).toBe(true);
        expect(isAppError(error, 'pipeline/failed')).toBe(true);
        expect(isAppError(error, 'issue/invalid')).toBe(false);
        expect(isAppError(new Error('plain'))).toBe(false);
    });

    test('the missing-bash error uses its code', () => {
        expect(isAppError(missingBashError(), 'shell/missing-bash')).toBe(true);
    });
});
