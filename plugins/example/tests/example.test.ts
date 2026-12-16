import { describe, expect, test } from 'bun:test';
import {
    PLUGIN_API_VERSION,
    type PluginRequestContext,
    type PluginRouteHandler,
    type PluginRouter,
    type PluginServer,
} from '@akoso/plugin-sdk';
import example, { EXAMPLE_PANELS, registerExampleRoutes } from '../src';

function fakeContext(input: {
    params?: Record<string, string>;
    query?: Record<string, string>;
    user?: { id: string; name?: string; email?: string };
}): PluginRequestContext {
    const json = (data: unknown, status = 200) =>
        new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
    const html = (body: string, status = 200) =>
        new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
    const params = input.params ?? {};
    const query = input.query ?? {};
    return {
        req: {
            method: 'GET',
            url: 'http://localhost/api/plugins/example/test',
            raw: new Request('http://localhost/api/plugins/example/test'),
            param: (name) => params[name],
            query: ((name?: string) =>
                name === undefined ? query : query[name]) as PluginRequestContext['req']['query'],
            header: () => undefined,
            json: async <T>() => ({}) as T,
            text: async () => '',
        },
        json,
        html,
        text: (body, status = 200) => new Response(body, { status }),
        redirect: (location) => new Response(null, { status: 302, headers: { location } }),
        header: () => {},
        status: () => {},
        get: (key) => (key === 'user' ? input.user : undefined),
    };
}

function captureRoutes(): {
    router: PluginRouter;
    get: (path: string) => PluginRouteHandler | undefined;
} {
    const handlers = new Map<string, PluginRouteHandler>();
    const register = (method: string) => (path: string, handler: PluginRouteHandler) => {
        handlers.set(`${method} ${path}`, handler);
    };
    const router: PluginRouter = {
        get: register('GET'),
        post: register('POST'),
        put: register('PUT'),
        patch: register('PATCH'),
        delete: register('DELETE'),
        all: register('ALL'),
    };
    return { router, get: (path) => handlers.get(`GET ${path}`) };
}

const server: PluginServer = {
    version: 'test',
    access: {
        can: () => true,
        assertCan: () => {},
        visibleProjects: () => ['alpha', 'beta'],
    },
};

describe('example plugin', () => {
    test('declares API v2 metadata and panels for every placement', () => {
        expect(example.id).toBe('example');
        expect(example.name).toBe('Example plugin');
        expect(example.version).toBe('1.0.0');
        expect(example.apiVersion).toBe(PLUGIN_API_VERSION);
        expect(EXAMPLE_PANELS.map((panel) => panel.placement)).toEqual(['overview', 'project', 'card']);
        expect(new Set(EXAMPLE_PANELS.map((panel) => panel.id)).size).toBe(EXAMPLE_PANELS.length);
        for (const panel of EXAMPLE_PANELS) {
            expect(panel.url.startsWith('/panels/')).toBe(true);
            expect(panel.title.length).toBeGreaterThan(0);
        }
    });

    test('serves /hello with the visible project count for the user', async () => {
        const { router, get } = captureRoutes();
        registerExampleRoutes(router, server);
        const handler = get('/hello');
        expect(handler).toBeDefined();
        const response = await handler?.(fakeContext({ user: { id: 'u1', name: 'Ada', email: 'ada@example.com' } }));
        expect(response?.status).toBe(200);
        expect(await response?.json()).toEqual({
            message: 'ok',
            data: {
                ok: true,
                plugin: 'example',
                name: 'Example plugin',
                user: 'Ada',
                visibleProjects: 2,
            },
        });
    });

    test('serves HTML panel pages per placement and 404s unknown ones', async () => {
        const { router, get } = captureRoutes();
        registerExampleRoutes(router, server);
        const panel = get('/panels/:placement');
        expect(panel).toBeDefined();
        const ok = await panel?.(
            fakeContext({
                params: { placement: 'project' },
                query: { project: 'alpha', issue: 'T-1' },
                user: { id: 'u1' },
            })
        );
        expect(ok?.status).toBe(200);
        expect(ok?.headers.get('content-type')).toContain('text/html');
        const body = await ok?.text();
        expect(body).toContain('Example project');
        expect(body).toContain('alpha');
        expect(body).toContain('Content-Security-Policy');
        const missing = await panel?.(fakeContext({ params: { placement: 'nope' }, user: { id: 'u1' } }));
        expect(missing?.status).toBe(404);
    });
});
