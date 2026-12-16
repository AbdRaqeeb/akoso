import { join } from 'node:path';
import { configDir, readJson, writeJsonAtomic } from '@akoso/shared';
import { defaultSettings } from './defaults';
import { deepMerge } from './merge';
import type { Settings } from './types';

export const settingsPath = (): string => join(configDir(), 'settings.json');

export function loadSettings(): Settings {
    return deepMerge(defaultSettings(), readJson(settingsPath(), {}));
}

export function saveSettings(settings: Settings): void {
    writeJsonAtomic(settingsPath(), settings);
}

/** Merge a partial patch into settings.json, keeping untouched keys, and return the loaded result. */
export function updateSettings(patch: Record<string, unknown>): Settings {
    const next = deepMerge(loadSettings(), patch);
    saveSettings(next);
    return loadSettings();
}
