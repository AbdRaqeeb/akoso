import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { configDir, readJson, writeJsonAtomic } from '@akoso/shared';
import { defaultSettings } from './defaults';
import { type ConfigWriteOptions, recordConfigChange } from './history';
import { deepMerge } from './merge';
import { validatePlugins } from './plugins';
import { configError } from './registry';
import type { Settings } from './types';

export const settingsPath = (): string => join(configDir(), 'settings.json');

/** Validate an OTLP/HTTP endpoint: empty turns telemetry off; otherwise an http(s) URL without credentials. */
export function validateTelemetryEndpoint(raw: unknown): string {
    if (typeof raw !== 'string') throw configError('telemetry.otlp_endpoint must be a string');
    const value = raw.trim();
    if (!value) return '';
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        throw configError(`telemetry.otlp_endpoint must be an http(s) URL: ${value}`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw configError('telemetry.otlp_endpoint must start with http:// or https://');
    }
    if (url.username || url.password) {
        throw configError('telemetry.otlp_endpoint must not include credentials');
    }
    return value;
}

function normalizeSettings(settings: Settings): Settings {
    return {
        ...settings,
        telemetry: { otlp_endpoint: validateTelemetryEndpoint(settings.telemetry?.otlp_endpoint ?? '') },
        plugins: validatePlugins(settings.plugins ?? [], 'plugins'),
    };
}

export function loadSettings(): Settings {
    const merged = deepMerge(defaultSettings(), readJson(settingsPath(), {})) as Settings;
    return normalizeSettings(merged);
}

export function saveSettings(settings: Settings, options?: ConfigWriteOptions): void {
    const path = settingsPath();
    const previous = existsSync(path) ? readFileSync(path, 'utf8') : null;
    const normalized = normalizeSettings(settings);
    writeJsonAtomic(path, normalized);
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
    const next = deepMerge(loadSettings(), patch) as Settings;
    next.telemetry = { otlp_endpoint: validateTelemetryEndpoint(next.telemetry?.otlp_endpoint ?? '') };
    saveSettings(next, options);
    return loadSettings();
}
