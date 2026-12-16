import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { configPath, defaultProject, loadProject, setConfigKey, validatePolicy } from '../src';
import { makeRepo, sandbox } from './helpers';

let box: ReturnType<typeof sandbox>;
beforeEach(() => {
    box = sandbox();
});
afterEach(() => box.cleanup());

describe('execution policy config', () => {
    test('defaults to an empty policy and loads per-label stage lists', () => {
        expect(defaultProject().policy).toEqual({});
        const repo = makeRepo(box.root, 'policy', {
            '.akoso/config.json': JSON.stringify({
                project: 'policy',
                policy: { security: ['verifier', 'security-reviewer'], docs: [] },
            }),
        });
        expect(loadProject(repo).policy).toEqual({
            security: ['verifier', 'security-reviewer'],
            docs: [],
        });
    });

    test('setConfigKey stores dotted policy keys and validates before writing', () => {
        const repo = makeRepo(box.root, 'keys', {
            '.akoso/config.json': JSON.stringify({ project: 'keys' }),
        });
        const cfg = loadProject(repo);
        expect(cfg.policy).toEqual({});
        const updated = setConfigKey(repo, 'policy.security', ['verifier', 'security-reviewer']);
        expect(updated.policy).toEqual({ security: ['verifier', 'security-reviewer'] });
        expect(JSON.parse(readFileSync(configPath(repo), 'utf8')).policy).toEqual({
            security: ['verifier', 'security-reviewer'],
        });
        const before = readFileSync(configPath(repo), 'utf8');
        expect(() => setConfigKey(repo, 'policy.bad', 'verifier')).toThrow(/must be a list of agent names/);
        expect(readFileSync(configPath(repo), 'utf8')).toBe(before);
        expect(() => validatePolicy({ security: 'verifier' })).toThrow(/must be a list of agent names/);
        expect(() => validatePolicy({ '': ['verifier'] })).toThrow(/empty label/);
        expect(() => validatePolicy({ security: ['bad name'] })).toThrow(/invalid agent name/);
        expect(validatePolicy({ security: ['verifier', 'verifier', 'reviewer'] })).toEqual({
            security: ['verifier', 'reviewer'],
        });
    });

    test('loadProject rejects malformed policy entries with a clear config error', () => {
        const repo = makeRepo(box.root, 'bad', {
            '.akoso/config.json': JSON.stringify({ project: 'bad', policy: { security: [42] } }),
        });
        expect(() => loadProject(repo)).toThrow(/policy\.security entries must be non-empty agent names/);
    });
});
