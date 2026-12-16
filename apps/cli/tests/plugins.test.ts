import { describe, expect, test } from 'bun:test';
import { builtins } from '../src/context';

describe('built-in plugins', () => {
    test('example plugin is registered statically so the compiled binary includes it', () => {
        const registry = builtins();
        const example = registry.plugins.find((plugin) => plugin.id === 'example');
        expect(example).toMatchObject({ id: 'example', name: 'Example plugin', apiVersion: 2 });
        expect(example?.panels.map((panel) => panel.placement)).toEqual(['overview', 'project', 'card']);
        expect(registry.panels().filter((panel) => panel.pluginId === 'example')).toHaveLength(3);
        expect(registry.pluginRoutes().map((entry) => entry.id)).toContain('example');
    });
});
