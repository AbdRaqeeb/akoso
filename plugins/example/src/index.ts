/**
 * Example plugin for Akoso API v2. It serves a JSON route, HTML panel pages
 * and declares one panel for each dashboard placement.
 */

import {
    definePlugin,
    isPanelPlacement,
    type PluginPanel,
    type PluginRequestContext,
    type PluginRouteHandler,
    type PluginRouter,
    type PluginServer,
    pluginUser,
} from '@akoso/plugin-sdk';

export const EXAMPLE_PANELS: PluginPanel[] = [
    { id: 'overview', title: 'Example overview', placement: 'overview', url: '/panels/overview' },
    { id: 'project', title: 'Example project', placement: 'project', url: '/panels/project' },
    { id: 'card', title: 'Example card', placement: 'card', url: '/panels/card' },
];

function escapeHtml(value: string): string {
    return value.replace(
        /[&<>"']/g,
        (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] as string
    );
}

function renderPanel(panel: PluginPanel, context: { project?: string; issue?: string }): string {
    const project = context.project?.trim() ?? '';
    const issue = context.issue?.trim() ?? '';
    const details = [
        project ? `<p>Project: <strong>${escapeHtml(project)}</strong></p>` : '',
        issue ? `<p>Issue: <strong>${escapeHtml(issue)}</strong></p>` : '',
    ]
        .filter(Boolean)
        .join('\n        ');
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
  <title>${escapeHtml(panel.title)}</title>
  <style>
    :root { color-scheme: light dark; --ink: #24262b; --muted: #5d6169; --line: #d9d8d4; --bg: #f7f6f3; }
    @media (prefers-color-scheme: dark) { :root { --ink: #eeede9; --muted: #a9adb5; --line: #3b3e45; --bg: #1b1d21; } }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 14px 16px; background: var(--bg); color: var(--ink); font: 14px/1.5 ui-sans-serif, -apple-system, 'Segoe UI', sans-serif; }
    h1 { margin: 0 0 4px; font-size: 15px; }
    p { margin: 4px 0 0; color: var(--muted); }
    strong { color: var(--ink); font-weight: 600; }
  </style>
</head>
<body>
  <main>
    <h1>${escapeHtml(panel.title)}</h1>
    <p>Example plugin · ${escapeHtml(panel.placement)} panel</p>
        ${details || '<p>No extra context supplied.</p>'}
  </main>
</body>
</html>`;
}

export function registerExampleRoutes(router: PluginRouter, server: PluginServer): void {
    const get: PluginRouter['get'] = (path, handler) => router.get(path, handler);
    get('/hello', (context: PluginRequestContext) => {
        const user = pluginUser(context);
        const visibleProjects = server.access.visibleProjects(user);
        return context.json({
            message: 'ok',
            data: {
                ok: true,
                plugin: 'example',
                name: 'Example plugin',
                user: user.name ?? user.email ?? user.id,
                visibleProjects: visibleProjects.length,
            },
        });
    });
    const panelRoute: PluginRouteHandler = (context) => {
        const requested = context.req.param('placement') ?? '';
        const panel = isPanelPlacement(requested)
            ? EXAMPLE_PANELS.find((entry) => entry.placement === requested)
            : EXAMPLE_PANELS.find((entry) => entry.id === requested);
        if (!panel) {
            return context.json({ message: `unknown panel: ${requested}`, data: null }, 404);
        }
        return context.html(
            renderPanel(panel, {
                project: context.req.query('project'),
                issue: context.req.query('issue'),
            })
        );
    };
    get('/panels/:placement', panelRoute);
}

const examplePlugin = definePlugin({
    id: 'example',
    name: 'Example plugin',
    version: '1.0.0',
    panels: EXAMPLE_PANELS,
    routes: registerExampleRoutes,
});

export default examplePlugin;
