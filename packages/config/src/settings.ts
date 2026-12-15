import { join } from 'node:path';
import { configDir, readJson, writeJsonAtomic } from '@alakoso/shared';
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
