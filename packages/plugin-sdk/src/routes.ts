/**
 * Plugin HTTP routes: the minimal router and server shapes a plugin may use.
 *
 * The server passes a real Hono sub-router mounted under `/api/plugins/<id>/`
 * and the application server object, so handlers share the normal auth,
 * services and access checks without plugin-sdk importing core or Hono.
 */

export interface PluginUser {
    id: string;
    name?: string | null;
    email?: string | null;
    role?: string | null;
}

export const PLUGIN_ACCESS_ACTIONS = [
    'view',
    'run',
    'edit_issue',
    'move',
    'comment',
    'approve',
    'manage_members',
    'settings',
    'remove',
] as const;
export type PluginAccessAction = (typeof PLUGIN_ACCESS_ACTIONS)[number];

export interface PluginAccessService {
    can(user: PluginUser, project: string, action: PluginAccessAction): boolean;
    visibleProjects(user: PluginUser): string[];
    assertCan(user: PluginUser, project: string, action: PluginAccessAction): void;
}

export interface PluginServer {
    version: string;
    access: PluginAccessService;
    db?: unknown;
    config?: unknown;
    registry?: unknown;
    repo?: unknown;
    services?: unknown;
    bus?: unknown;
    feed?: unknown;
    runsRoot?: string;
    previewsRoot?: string;
    webDir?: string;
    token?: () => string;
}

export interface PluginRequestContext {
    req: {
        readonly method: string;
        readonly url: string;
        readonly raw: Request;
        param(name: string): string | undefined;
        query(name: string): string | undefined;
        query(): Record<string, string>;
        header(name: string): string | undefined;
        json<T = unknown>(): Promise<T>;
        text(): Promise<string>;
    };
    json(data: unknown, status?: number, headers?: Record<string, string>): Response;
    html(html: string, status?: number, headers?: Record<string, string>): Response;
    text(text: string, status?: number, headers?: Record<string, string>): Response;
    redirect(location: string, status?: number): Response;
    header(name: string, value: string): void;
    status(code: number): void;
    get(key: string): unknown;
}

export type PluginRouteHandler = (context: PluginRequestContext) => Response | Promise<Response>;

/** The subset of Hono's router API plugins use. Paths are relative to `/api/plugins/<id>/`. */
export interface PluginRouter {
    get(path: string, handler: PluginRouteHandler): unknown;
    post(path: string, handler: PluginRouteHandler): unknown;
    put(path: string, handler: PluginRouteHandler): unknown;
    patch(path: string, handler: PluginRouteHandler): unknown;
    delete(path: string, handler: PluginRouteHandler): unknown;
    all(path: string, handler: PluginRouteHandler): unknown;
}

/** The authenticated user set by the server's auth middleware. */
export function pluginUser(context: PluginRequestContext): PluginUser {
    const user = context.get('user') as PluginUser | undefined;
    if (!user) throw new Error('plugin route requires an authenticated user');
    return user;
}
