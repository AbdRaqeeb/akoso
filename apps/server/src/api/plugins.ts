/** Plugin metadata HTTP routes: authenticated plugin and dashboard panel listings. */

import type { Context } from 'hono';
import { serverErrorResponse, successResponse } from '../lib/response';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { currentUser } from './context';

export function pluginsHttpService(server: Server) {
    function registerPluginRoutes(router: Router) {
        router.get('/plugins', list);
        router.get('/plugins/panels', listPanels);
    }

    function list(context: Context) {
        try {
            currentUser(context);
            const plugins = server.registry.plugins.map((plugin) => ({
                id: plugin.id,
                name: plugin.name,
                version: plugin.version,
                apiVersion: plugin.apiVersion,
                panels: plugin.panels.map((panel) => ({
                    id: panel.id,
                    title: panel.title,
                    placement: panel.placement,
                    url: panel.url,
                })),
            }));
            const panels = server.registry.panels().map((panel) => ({
                pluginId: panel.pluginId,
                pluginName: panel.pluginName,
                id: panel.id,
                title: panel.title,
                placement: panel.placement,
                url: panel.url,
            }));
            return successResponse(context, HttpStatusCode.Ok, 'Plugins listed', { plugins, panels });
        } catch (error) {
            return serverErrorResponse(context, '[PluginsHttpService][List]', error);
        }
    }

    function listPanels(context: Context) {
        try {
            currentUser(context);
            const panels = server.registry.panels().map((panel) => ({
                pluginId: panel.pluginId,
                pluginName: panel.pluginName,
                id: panel.id,
                title: panel.title,
                placement: panel.placement,
                url: panel.url,
            }));
            return successResponse(context, HttpStatusCode.Ok, 'Plugin panels listed', panels);
        } catch (error) {
            return serverErrorResponse(context, '[PluginsHttpService][ListPanels]', error);
        }
    }

    return { registerPluginRoutes };
}
