import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { configDir, readJson, writeJsonAtomic } from '@akoso/shared';
import { defaultSettings } from './defaults';
import { type ConfigWriteOptions, recordConfigChange } from './history';
import { deepMerge } from './merge';
import type { Settings } from './types';

export const settingsPath = (): string => join(configDir(), 'settings.json');

export function loadSettings(): Settings {
    return deepMerge(defaultSettings(), readJson(settingsPath(), {}));
}

export function saveSettings(settings: Settings, options?: ConfigWriteOptions): void {
    const path = settingsPath();
    const previous = existsSync(path) ? readFileSync(path, 'utf8') : null;
    writeJsonAtomic(path, settings);
    const snapshot = readFileSync(path, 'utf8');
    recordConfigChange(options, {
        repo: null,
        target: 'settings',
        path: 'settings.json',
        snapshot,
        previous,
    });
}

/** Merge a partial patch into settings.json, keeping untouched keys, and return the loaded result. */
export function updateSettings(patch: Record<string, unknown>, options?: ConfigWriteOptions): Settings {
    const next = deepMerge(loadSettings(), patch);
    saveSettings(next, options);
    return loadSettings();
}
