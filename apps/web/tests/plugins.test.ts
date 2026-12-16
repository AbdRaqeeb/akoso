import { describe, expect, test } from 'bun:test';
import { buildPanelUrl, PANEL_IFRAME_SANDBOX, panelIframeAttributes, panelsForPlacement } from '../src/lib/plugins';
import type { PluginPanelInfo } from '../src/lib/types';

const panel = (id: string, placement: PluginPanelInfo['placement']): PluginPanelInfo => ({
    pluginId: 'example',
    pluginName: 'Example plugin',
    id,
    title: id,
    placement,
    url: `/api/plugins/example/panels/${id}`,
});

describe('web plugin helpers', () => {
    const panels = [panel('overview', 'overview'), panel('project', 'project'), panel('card', 'card')];

    test('filters panels by placement', () => {
        expect(panelsForPlacement(panels, 'overview').map((p) => p.id)).toEqual(['overview']);
        expect(panelsForPlacement(panels, 'project').map((p) => p.id)).toEqual(['project']);
        expect(panelsForPlacement(panels, 'card').map((p) => p.id)).toEqual(['card']);
        expect(panelsForPlacement([], 'card')).toEqual([]);
    });

    test('builds panel urls that preserve query/hash and add context', () => {
        expect(buildPanelUrl('/api/plugins/example/panels/overview')).toBe('/api/plugins/example/panels/overview');
        expect(buildPanelUrl('/api/plugins/example/panels/overview?x=1#top', { project: 'alpha beta' })).toBe(
            '/api/plugins/example/panels/overview?x=1&project=alpha+beta#top'
        );
        expect(buildPanelUrl('/api/plugins/example/panels/card', { project: 'alpha', issue: 'T-1' })).toBe(
            '/api/plugins/example/panels/card?project=alpha&issue=T-1'
        );
        expect(buildPanelUrl('/api/plugins/example/panels/card', { project: '', issue: '' })).toBe(
            '/api/plugins/example/panels/card'
        );
    });

    test('rejects unsafe panel urls', () => {
        expect(buildPanelUrl('javascript:alert(1)')).toBe('');
        expect(buildPanelUrl('https://evil.example/x')).toBe('');
        expect(buildPanelUrl('//evil.example/x')).toBe('');
        expect(buildPanelUrl('/api/other/x')).toBe('');
        expect(buildPanelUrl('/api/plugins/../../escape')).toBe('');
        expect(buildPanelUrl('')).toBe('');
    });

    test('iframe attributes are sandboxed, lazy and do not send referrers', () => {
        expect(panelIframeAttributes()).toEqual({
            sandbox: 'allow-scripts',
            referrerPolicy: 'no-referrer',
            loading: 'lazy',
        });
        expect(PANEL_IFRAME_SANDBOX).toBe('allow-scripts');
        expect(PANEL_IFRAME_SANDBOX).not.toContain('allow-same-origin');
        expect(PANEL_IFRAME_SANDBOX).not.toContain('allow-top-navigation');
    });
});
