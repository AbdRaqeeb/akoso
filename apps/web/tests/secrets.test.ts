import { describe, expect, test } from 'bun:test';
import { isValidSecretName } from '../src/lib/secrets';

describe('web secret name validation', () => {
    test('accepts uppercase env names and rejects reserved or malformed names', () => {
        expect(isValidSecretName('API_KEY')).toBe(true);
        expect(isValidSecretName('  DATABASE_URL_2  ')).toBe(true);
        expect(isValidSecretName('api_key')).toBe(false);
        expect(isValidSecretName('1KEY')).toBe(false);
        expect(isValidSecretName('BAD-NAME')).toBe(false);
        expect(isValidSecretName('')).toBe(false);
        expect(isValidSecretName('AKOSO_RUN_ID')).toBe(false);
        expect(isValidSecretName('A'.repeat(129))).toBe(false);
    });
});
