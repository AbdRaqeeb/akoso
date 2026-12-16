import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { newRegistry } from '@akoso/core';
import { definePlugin } from '@akoso/plugin-sdk';
import examplePlugin from '../../../../plugins/example/src';
import { newTestServer } from '../utils/server';

let server: Awaited<ReturnType<typeof newTestServer>>;

beforeEach(async () => {
    const registry = newRegistry(() => ({ info() {}, warn() {}, error() {} }));
    await registry.use(examplePlugin, {}, '@akoso/plugin-example');
    server = await newTestServer({ registry });
});
afterEach(() => {
    server.close();
    rmSync(server.dir, { recursive: true, force: true });
});

describe('plugins API and routes', () => {
    test('lists plugin metadata and panels for authenticated users', async () => {
        const res = await server.call('GET', '/api/plugins');
        expect(res.status).toBe(200);
        expect(res.body.data.plugins).toEqual([
            {
                id: 'example',
                name: 'Example plugin',
                version: '1.0.0',
                apiVersion: 2,
                panels: [
                    {
                        id: 'overview',
                        title: 'Example overview',
                        placement: 'overview',
                        url: '/api/plugins/example/panels/overview',
                    },
                    {
                        id: 'project',
                        title: 'Example project',
                        placement: 'project',
                        url: '/api/plugins/example/panels/project',
                    },
                    {
                        id: 'card',
                        title: 'Example card',
                        placement: 'card',
                        url: '/api/plugins/example/panels/card',
                    },
                ],
            },
        ]);
        expect(res.body.data.panels).toHaveLength(3);
        expect(res.body.data.panels[0]).toEqual({
            pluginId: 'example',
            pluginName: 'Example plugin',
            id: 'overview',
            title: 'Example overview',
            placement: 'overview',
            url: '/api/plugins/example/panels/overview',
        });
        const panels = await server.call('GET', '/api/plugins/panels');
        expect(panels.status).toBe(200);
        expect(panels.body.data).toHaveLength(3);
    });

    test('requires authentication on metadata and plugin routes', async () => {
        const metadata = await server.app.request('http://box:4500/api/plugins');
        expect(metadata.status).toBe(401);
        const hello = await server.app.request('http://box:4500/api/plugins/example/hello');
        expect(hello.status).toBe(401);
        const panel = await server.app.request('http://box:4500/api/plugins/example/panels/overview');
        expect(panel.status).toBe(401);
    });

    test('mounts example routes and HTML panels under /api/plugins/example', async () => {
        const hello = await server.call('GET', '/api/plugins/example/hello');
        expect(hello.status).toBe(200);
        expect(hello.body.data).toMatchObject({ ok: true, plugin: 'example', visibleProjects: 0 });

        const panel = await server.request('/api/plugins/example/panels/project?project=alpha&issue=T-1');
        expect(panel.status).toBe(200);
        expect(panel.headers.get('content-type')).toContain('text/html');
        const html = await panel.text();
        expect(html).toContain('Example project');
        expect(html).toContain('alpha');
        expect(html).toContain('T-1');
        expect(html).toContain('Content-Security-Policy');
    });

    test('unknown plugins and plugin paths return 404', async () => {
        expect((await server.call('GET', '/api/plugins/ghost/hello')).status).toBe(404);
        expect((await server.call('GET', '/api/plugins/example/nope')).status).toBe(404);
        expect((await server.call('GET', '/api/plugins/example/panels/nope')).status).toBe(404);
    });

    test('a plugin targeting another API version is not exposed', async () => {
        const registry = newRegistry(() => ({ info() {}, warn() {}, error() {} }));
        await expect(
            registry.use(definePlugin({ id: 'old', name: 'Old', version: '1', apiVersion: 1, setup() {} }))
        ).rejects.toThrow('plugin API v1');
        const fresh = await newTestServer({ registry });
        try {
            const res = await fresh.call('GET', '/api/plugins');
            expect(res.status).toBe(200);
            expect(res.body.data).toEqual({ plugins: [], panels: [] });
        } finally {
            fresh.close();
            rmSync(fresh.dir, { recursive: true, force: true });
        }
    });

    test('a plugin whose route registration throws does not break the app', async () => {
        const registry = newRegistry(() => ({ info() {}, warn() {}, error() {} }));
        await registry.use(
            definePlugin({
                id: 'broken',
                name: 'Broken',
                version: '1',
                setup() {},
                routes() {
                    throw new Error('boom');
                },
            }),
            {},
            'broken'
        );
        const fresh = await newTestServer({ registry });
        try {
            const res = await fresh.call('GET', '/api/plugins');
            expect(res.status).toBe(200);
            expect(res.body.data.plugins.map((plugin: { id: string }) => plugin.id)).toEqual(['broken']);
            expect((await fresh.call('GET', '/api/plugins/broken/x')).status).toBe(404);
        } finally {
            fresh.close();
            rmSync(fresh.dir, { recursive: true, force: true });
        }
    });
});
