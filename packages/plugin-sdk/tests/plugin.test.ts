import { describe, expect, test } from 'bun:test';
import { definePlugin, PLUGIN_API_VERSION, pluginApiVersionError, pluginPanelUrl, validatePluginPanels } from '../src';

describe('plugin-sdk v2', () => {
    test('defaults definePlugin to the current API version and keeps explicit values checkable', () => {
        const plugin = definePlugin({ id: 'demo', version: '1', setup() {} });
        expect(plugin.apiVersion).toBe(PLUGIN_API_VERSION);
        expect(PLUGIN_API_VERSION).toBe(2);
        expect(pluginApiVersionError(plugin)).toBeNull();
        expect(pluginApiVersionError({ id: 'old', apiVersion: 1 })).toContain('plugin old');
        expect(pluginApiVersionError({ id: 'old', apiVersion: 1 })).toContain('v1');
        expect(pluginApiVersionError({ id: 'old', apiVersion: 1 })).toContain('v2');
        expect(pluginApiVersionError({ id: 'missing' })).toContain('does not declare apiVersion');
        expect(pluginApiVersionError({ id: 'future', apiVersion: 3 })).toContain('plugin API v3');
    });

    test('normalises panel urls under /api/plugins/<id>/ and rejects unsafe paths', () => {
        expect(pluginPanelUrl('demo', '/panels/home')).toBe('/api/plugins/demo/panels/home');
        expect(pluginPanelUrl('demo', 'panels/home?x=1#top')).toBe('/api/plugins/demo/panels/home?x=1#top');
        expect(pluginPanelUrl('demo', '/api/plugins/demo/panels/home')).toBe('/api/plugins/demo/panels/home');
        expect(() => pluginPanelUrl('demo', 'javascript:alert(1)')).toThrow();
        expect(() => pluginPanelUrl('demo', 'https://evil.example/x')).toThrow();
        expect(() => pluginPanelUrl('demo', '//evil.example/x')).toThrow();
        expect(() => pluginPanelUrl('demo', '/api/plugins/other/x')).toThrow();
        expect(() => pluginPanelUrl('demo', '../escape')).toThrow();
        expect(() => pluginPanelUrl('Bad Id', '/x')).toThrow();
    });

    test('validates panel ids, titles, placements and duplicates', () => {
        const panels = validatePluginPanels('demo', [
            { id: 'home', title: 'Home', placement: 'overview', url: '/home' },
            { id: 'card', title: 'Card', placement: 'card', url: '/card' },
            { id: 'project', title: 'Project', placement: 'project', url: '/project' },
        ]);
        expect(panels.map((panel) => panel.url)).toEqual([
            '/api/plugins/demo/home',
            '/api/plugins/demo/card',
            '/api/plugins/demo/project',
        ]);
        expect(validatePluginPanels('demo', undefined)).toEqual([]);
        expect(() => validatePluginPanels('demo', 'nope')).toThrow('panels must be an array');
        expect(() => validatePluginPanels('demo', [{ id: 'a', title: 'A', placement: 'side', url: '/a' }])).toThrow(
            'placement'
        );
        expect(() =>
            validatePluginPanels('demo', [
                { id: 'a', title: 'A', placement: 'overview', url: '/a' },
                { id: 'a', title: 'B', placement: 'card', url: '/b' },
            ])
        ).toThrow('duplicate panel id');
    });
});
