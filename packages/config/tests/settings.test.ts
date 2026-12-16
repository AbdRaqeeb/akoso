import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultSettings, loadSettings, saveSettings, updateSettings, validateTelemetryEndpoint } from '../src';
import { sandbox } from './helpers';

let box: ReturnType<typeof sandbox>;
beforeEach(() => {
    box = sandbox();
});
afterEach(() => box.cleanup());

describe('settings defaults', () => {
    test('server.base_url, server.trusted_origins and auth.local_bypass have safe defaults', () => {
        const settings = loadSettings();
        expect(settings.server).toEqual({ base_url: 'http://127.0.0.1:4500', trusted_origins: [] });
        expect(settings.auth.local_bypass).toBe(true);
    });

    test('settings.json overrides server and auth keys while keeping the rest', () => {
        const base = loadSettings();
        saveSettings({
            ...base,
            server: { base_url: 'https://akoso.example', trusted_origins: ['https://app.example'] },
            auth: { ...base.auth, local_bypass: false },
        });
        const loaded = loadSettings();
        expect(loaded.server.base_url).toBe('https://akoso.example');
        expect(loaded.server.trusted_origins).toEqual(['https://app.example']);
        expect(loaded.auth.local_bypass).toBe(false);
        expect(loaded.ui.port).toBe(4500);
    });

    test('retention defaults to 30 days / keep 3 runs and merges overrides', () => {
        expect(defaultSettings().retention).toEqual({ runs_days: 30, keep_last_per_task: 3 });
        const settings = loadSettings();
        expect(settings.retention).toEqual({ runs_days: 30, keep_last_per_task: 3 });
        updateSettings({ retention: { runs_days: 7 } });
        expect(loadSettings().retention).toEqual({ runs_days: 7, keep_last_per_task: 3 });
        saveSettings({
            ...loadSettings(),
            retention: { runs_days: 14, keep_last_per_task: 5 },
        });
        expect(loadSettings().retention).toEqual({ runs_days: 14, keep_last_per_task: 5 });
    });

    test('plugins accept strings and {use, options} objects, normalize them and reject invalid entries', () => {
        expect(defaultSettings().plugins).toEqual([]);
        expect(loadSettings().plugins).toEqual([]);
        const dir = join(box.root, 'config', 'akoso');
        mkdirSync(dir, { recursive: true });
        writeFileSync(
            join(dir, 'settings.json'),
            JSON.stringify({ plugins: ['@akoso/plugin-example', { use: '@scope/p', options: { a: 1 } }] })
        );
        expect(loadSettings().plugins).toEqual([
            { use: '@akoso/plugin-example' },
            { use: '@scope/p', options: { a: 1 } },
        ]);
        expect(updateSettings({ plugins: ['@akoso/plugin-example'] }).plugins).toEqual([
            { use: '@akoso/plugin-example' },
        ]);
        for (const bad of [
            'nope',
            [''],
            [42],
            [{ options: {} }],
            [{ use: 'x', options: [] }],
            [{ use: 'x', extra: 1 }],
        ]) {
            expect(() => updateSettings({ plugins: bad })).toThrow();
        }
        expect(loadSettings().plugins).toEqual([{ use: '@akoso/plugin-example' }]);
    });

    test('telemetry defaults off, accepts an http(s) endpoint and validates updates', () => {
        expect(defaultSettings().telemetry).toEqual({ otlp_endpoint: '' });
        expect(loadSettings().telemetry).toEqual({ otlp_endpoint: '' });

        const updated = updateSettings({ telemetry: { otlp_endpoint: '  http://127.0.0.1:4318  ' } });
        expect(updated.telemetry).toEqual({ otlp_endpoint: 'http://127.0.0.1:4318' });
        expect(loadSettings().retention).toEqual({ runs_days: 30, keep_last_per_task: 3 });

        saveSettings({ ...loadSettings(), telemetry: { otlp_endpoint: 'https://otel.example.test' } });
        expect(loadSettings().telemetry.otlp_endpoint).toBe('https://otel.example.test');

        // An empty endpoint turns telemetry off again.
        expect(updateSettings({ telemetry: { otlp_endpoint: '' } }).telemetry.otlp_endpoint).toBe('');

        for (const bad of ['not a url', 'ftp://otel.example', 'http://user:pass@otel.example', 42]) {
            expect(() => validateTelemetryEndpoint(bad)).toThrow();
            expect(() => updateSettings({ telemetry: { otlp_endpoint: bad } })).toThrow();
        }
        expect(loadSettings().telemetry.otlp_endpoint).toBe('');
    });
});
