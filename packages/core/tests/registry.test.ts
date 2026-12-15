import { describe, expect, test } from 'bun:test';
import { definePlugin } from '@alakoso/plugin-sdk';
import { Registry } from '../src';
import { seen } from './fixtures-plugin';

const quiet = () => ({ info() {}, warn() {}, error() {} });

describe('registry', () => {
    test('loads a plugin from a file path; it registers a source and hears events', async () => {
        const reg = new Registry(quiet);
        const failures = await reg.load(
            [{ use: './tests/fixtures-plugin.ts', options: { title: 'hello' } }],
            `${import.meta.dir}/..`
        );
        expect(failures).toEqual([]);
        expect(reg.plugins.map((p) => p.name)).toEqual(['fixture']);
        const tasks = await reg.source('fixture').load({ repo: '/x', options: {} });
        expect(tasks[0]?.title).toBe('hello');
        await reg.bus.emit({ type: 'run.finished', project: 'p', task: 'T1', runId: 1, state: 'merged', costUsd: 0 });
        expect(seen).toContain('p/T1:merged');
    });

    test('a missing plugin is reported, not thrown', async () => {
        const reg = new Registry(quiet);
        const failures = await reg.load([{ use: './does-not-exist.ts' }]);
        expect(failures).toHaveLength(1);
    });

    test('rejects plugins written for a newer API and duplicate ids', async () => {
        const reg = new Registry(quiet);
        const future = definePlugin({ name: 'future', version: '1', apiVersion: 99, setup() {} });
        expect(reg.use(future)).rejects.toThrow('plugin API v99');
        const dup = definePlugin({
            name: 'dup',
            version: '1',
            setup(ctx) {
                const src = { kind: 'source' as const, id: 's', displayName: 's', load: async () => [] };
                ctx.registerSource(src);
                ctx.registerSource(src);
            },
        });
        expect(reg.use(dup)).rejects.toThrow('already registered');
    });

    test('a failing event handler does not stop the others', async () => {
        const errors: string[] = [];
        const reg = new Registry(() => ({ info() {}, warn() {}, error: (m) => errors.push(m) }));
        let reached = false;
        reg.bus.on('issue.created', () => {
            throw new Error('bad handler');
        });
        reg.bus.on('issue.created', () => {
            reached = true;
        });
        await reg.bus.emit({ type: 'issue.created', project: 'p', key: 'A', title: 't' });
        expect(reached).toBe(true);
        expect(errors[0]).toContain('bad handler');
    });

    test('unknown runner names list what is registered', () => {
        expect(() => new Registry(quiet).runner('codex')).toThrow('registered: none');
    });
});
