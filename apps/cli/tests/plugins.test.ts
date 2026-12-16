import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultProject, defaultSettings, initProject, loadSettings, settingsPath } from '@akoso/config';
import { openDb } from '@akoso/db';
import { runSync } from '@akoso/shared';
import { builtins, loadConfiguredPlugins } from '../src/context';

describe('built-in plugins', () => {
    test('example plugin is not registered by default, but stays in the binary statically', () => {
        const registry = builtins();
        expect(registry.plugins).toEqual([]);
        expect(registry.panels()).toEqual([]);
        expect(registry.pluginRoutes()).toEqual([]);
        expect(defaultSettings().plugins).toEqual([]);
        expect(defaultProject().plugins).toEqual([]);
    });

    test('configured loading registers the example plugin from string and object entries', async () => {
        const asString = builtins();
        expect(await loadConfiguredPlugins(asString, ['@akoso/plugin-example'], process.cwd())).toEqual([]);
        const example = asString.plugins.find((plugin) => plugin.id === 'example');
        expect(example).toMatchObject({ id: 'example', name: 'Example plugin', apiVersion: 2 });
        expect(example?.panels.map((panel) => panel.placement)).toEqual(['overview', 'project', 'card']);
        expect(asString.panels().filter((panel) => panel.pluginId === 'example')).toHaveLength(3);
        expect(asString.pluginRoutes().map((entry) => entry.id)).toContain('example');

        const asObject = builtins();
        const failures = await loadConfiguredPlugins(
            asObject,
            [{ use: '@akoso/plugin-example', options: { hello: true } }],
            process.cwd()
        );
        expect(failures).toEqual([]);
        expect(asObject.plugins.map((plugin) => plugin.id)).toEqual(['example']);
    });

    test('invalid entries and missing modules are collected as failures without crashing', async () => {
        const registry = builtins();
        const failures = await loadConfiguredPlugins(
            registry,
            [
                '',
                42,
                { use: '' },
                { use: '@akoso/plugin-example', options: [] },
                { use: 'x', extra: true },
                '@akoso/plugin-does-not-exist',
            ],
            process.cwd()
        );
        expect(failures).toHaveLength(6);
        expect(failures.map((failure) => failure.error)).toEqual([
            expect.stringContaining('non-empty'),
            expect.stringContaining('package name or'),
            expect.stringContaining('non-empty'),
            expect.stringContaining('options must be an object'),
            expect.stringContaining('unknown field'),
            expect.any(String),
        ]);
        expect(registry.plugins).toEqual([]);
    });

    test('settings accept string and object plugin entries, validate bad ones, and init keeps plugins empty', () => {
        const root = mkdtempSync(join(tmpdir(), 'akoso-plugin-cfg-'));
        const saved = { ...process.env };
        try {
            process.env.XDG_CONFIG_HOME = join(root, 'config');
            process.env.XDG_DATA_HOME = join(root, 'data');
            process.env.LOCALAPPDATA = join(root, 'local');
            mkdirSync(join(root, 'config', 'akoso'), { recursive: true });
            writeFileSync(
                settingsPath(),
                JSON.stringify({
                    plugins: ['@akoso/plugin-example', { use: '@scope/p', options: { enabled: true } }],
                })
            );
            const loaded = loadSettings();
            expect(loaded.plugins).toEqual([
                { use: '@akoso/plugin-example' },
                { use: '@scope/p', options: { enabled: true } },
            ]);
            writeFileSync(settingsPath(), JSON.stringify({ plugins: ['', 42, { use: 'x', options: [] }] }));
            expect(() => loadSettings()).toThrow();

            const repo = join(root, 'repo');
            mkdirSync(repo, { recursive: true });
            runSync(['git', 'init', '-q', '-b', 'main', repo]);
            runSync(['git', '-C', repo, 'config', 'user.email', 't@example.com']);
            runSync(['git', '-C', repo, 'config', 'user.name', 't']);
            runSync(['git', '-C', repo, 'commit', '-q', '--allow-empty', '-m', 'init']);
            writeFileSync(settingsPath(), JSON.stringify({ plugins: [] }));
            const db = openDb(join(root, 'test.db'));
            try {
                const result = initProject(db, repo);
                expect(result.config.plugins).toEqual([]);
                const raw = JSON.parse(readFileSync(join(repo, '.akoso', 'config.json'), 'utf8')) as {
                    plugins: unknown;
                };
                expect(raw.plugins).toEqual([]);
                expect(defaultSettings().plugins).toEqual([]);
            } finally {
                db.close(true);
            }
        } finally {
            process.env = saved;
            rmSync(root, { recursive: true, force: true });
        }
    });
});
