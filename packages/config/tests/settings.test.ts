import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { loadSettings, saveSettings } from '../src';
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
});
