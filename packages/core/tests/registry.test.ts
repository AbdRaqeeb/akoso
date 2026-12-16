import { describe, expect, test } from 'bun:test';
import { definePlugin } from '@akoso/plugin-sdk';
import { newRegistry } from '../src';
import { seen } from './fixtures-plugin';

const quiet = () => ({ info() {}, warn() {}, error() {} });

describe('registry', () => {
    test('loads a plugin from a file path; it registers a source and hears events', async () => {
        const reg = newRegistry(quiet);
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
        const reg = newRegistry(quiet);
        const failures = await reg.load([{ use: './does-not-exist.ts' }]);
        expect(failures).toHaveLength(1);
    });

    test('rejects plugins with mismatched or missing API versions and duplicate ids', async () => {
        const reg = newRegistry(quiet);
        const future = definePlugin({ id: 'future', name: 'future', version: '1', apiVersion: 99, setup() {} });
        await expect(reg.use(future)).rejects.toThrow('plugin future is built for plugin API v99');
        const v1 = definePlugin({ id: 'old', name: 'old', version: '1', apiVersion: 1, setup() {} });
        await expect(reg.use(v1)).rejects.toThrow('plugin old is built for plugin API v1');
        const missing = { id: 'missing', name: 'missing', version: '1', setup() {} } as unknown as Parameters<
            typeof reg.use
        >[0];
        await expect(reg.use(missing)).rejects.toThrow('does not declare apiVersion');
        const unknown = { id: 'weird', version: '1', apiVersion: '2' } as unknown as Parameters<typeof reg.use>[0];
        await expect(reg.use(unknown)).rejects.toThrow('plugin API v2');
        expect(reg.plugins).toEqual([]);
        expect(reg.panels()).toEqual([]);
        expect(reg.pluginRoutes()).toEqual([]);

        const dup = definePlugin({
            id: 'dup',
            name: 'dup',
            version: '1',
            setup(ctx) {
                const src = { kind: 'source' as const, id: 's', displayName: 's', load: async () => [] };
                ctx.registerSource(src);
                ctx.registerSource(src);
            },
        });
        await expect(reg.use(dup)).rejects.toThrow('already registered');
    });

    test('accepts API v2 plugins with panels, routes and metadata', async () => {
        const reg = newRegistry(quiet);
        const plugin = definePlugin({
            id: 'v2',
            name: 'V2 plugin',
            version: '2.0.0',
            panels: [
                { id: 'home', title: 'Home', placement: 'overview', url: '/panels/home' },
                { id: 'card', title: 'Card', placement: 'card', url: 'panels/card?compact=1' },
                {
                    id: 'project',
                    title: 'Project',
                    placement: 'project',
                    url: '/api/plugins/v2/panels/project',
                },
            ],
            setup() {},
            routes(router) {
                router.get('/hello', (context) => context.text('ok'));
            },
        });
        await reg.use(plugin);
        expect(reg.plugins).toHaveLength(1);
        expect(reg.plugins[0]).toMatchObject({
            id: 'v2',
            name: 'V2 plugin',
            version: '2.0.0',
            apiVersion: 2,
        });
        expect(reg.panels()).toEqual([
            {
                id: 'home',
                title: 'Home',
                placement: 'overview',
                url: '/api/plugins/v2/panels/home',
                pluginId: 'v2',
                pluginName: 'V2 plugin',
            },
            {
                id: 'card',
                title: 'Card',
                placement: 'card',
                url: '/api/plugins/v2/panels/card?compact=1',
                pluginId: 'v2',
                pluginName: 'V2 plugin',
            },
            {
                id: 'project',
                title: 'Project',
                placement: 'project',
                url: '/api/plugins/v2/panels/project',
                pluginId: 'v2',
                pluginName: 'V2 plugin',
            },
        ]);
        expect(reg.pluginRoutes().map((entry) => entry.id)).toEqual(['v2']);
        expect(reg.pluginRoutes()[0]?.routes).toBe(plugin.routes);
        await expect(reg.use(plugin)).rejects.toThrow('loaded twice');
    });

    test('rejects invalid panel metadata and unsafe urls', async () => {
        const reg = newRegistry(quiet);
        const base = { id: 'badpan', version: '1', setup() {} };
        await expect(
            reg.use(
                definePlugin({
                    ...base,
                    panels: [{ id: 'x', title: 'X', placement: 'nope' as 'overview', url: '/x' }],
                })
            )
        ).rejects.toThrow('placement must be one of');
        await expect(
            reg.use(
                definePlugin({
                    ...base,
                    panels: [
                        { id: 'x', title: 'X', placement: 'overview', url: '/x' },
                        { id: 'x', title: 'Y', placement: 'card', url: '/y' },
                    ],
                })
            )
        ).rejects.toThrow('duplicate panel id');
        await expect(
            reg.use(
                definePlugin({
                    ...base,
                    panels: [{ id: 'x', title: 'X', placement: 'overview', url: 'javascript:alert(1)' }],
                })
            )
        ).rejects.toThrow('must be a path');
        await expect(
            reg.use(
                definePlugin({
                    ...base,
                    panels: [{ id: 'x', title: 'X', placement: 'overview', url: '/api/plugins/other/x' }],
                })
            )
        ).rejects.toThrow('must be a path');
        await expect(
            reg.use(
                definePlugin({
                    ...base,
                    panels: [{ id: 'x', title: '', placement: 'overview', url: '/x' }],
                })
            )
        ).rejects.toThrow('needs a non-empty title');
        expect(reg.plugins).toEqual([]);
    });

    test('load skips version mismatches, reports the clear reason and keeps valid plugins', async () => {
        const reg = newRegistry(quiet);
        const failures = await reg.load(
            [
                { use: './tests/fixtures-plugin-v1.ts' },
                { use: './tests/fixtures-plugin.ts', options: { title: 'hello' } },
            ],
            `${import.meta.dir}/..`
        );
        expect(failures).toHaveLength(1);
        expect(failures[0]?.spec.use).toBe('./tests/fixtures-plugin-v1.ts');
        expect(failures[0]?.error).toContain('plugin old-fixture is built for plugin API v1');
        expect(failures[0]?.error).toContain('supports plugin API v2');
        expect(reg.plugins.map((plugin) => plugin.id)).toEqual(['fixture']);
    });

    test('a failing event handler does not stop the others', async () => {
        const errors: string[] = [];
        const reg = newRegistry(() => ({ info() {}, warn() {}, error: (m) => errors.push(m) }));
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
        expect(() => newRegistry(quiet).runner('codex')).toThrow('registered: none');
    });
});
