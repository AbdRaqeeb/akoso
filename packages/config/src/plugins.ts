/** Validate plugin entries from settings/config and normalize strings to `{ use }` objects. */

import { isPlain } from './merge';
import { configError } from './registry';
import type { PluginConfig } from './types';

export function validatePlugins(value: unknown, where = 'plugins'): PluginConfig[] {
    if (!Array.isArray(value)) {
        throw configError(`${where} must be a list of plugin names or { use, options } entries`);
    }
    const out: PluginConfig[] = [];
    for (let index = 0; index < value.length; index++) {
        const raw = value[index];
        const at = `${where}[${index}]`;
        let entry: PluginConfig;
        if (typeof raw === 'string') {
            const use = raw.trim();
            if (!use) throw configError(`${at} must be a non-empty plugin name or path`);
            entry = { use };
        } else if (isPlain(raw)) {
            for (const key of Object.keys(raw)) {
                if (key !== 'use' && key !== 'options') {
                    throw configError(`${at}: unknown field "${key}" (allowed: use, options)`);
                }
            }
            if (typeof raw.use !== 'string' || !raw.use.trim()) {
                throw configError(`${at}.use must be a non-empty plugin name or path`);
            }
            entry = { use: raw.use.trim() };
            if (raw.options !== undefined) {
                if (!isPlain(raw.options)) throw configError(`${at}.options must be an object`);
                entry.options = structuredClone(raw.options);
            }
        } else {
            throw configError(`${at} must be a plugin name or { use, options } entry`);
        }
        out.push(entry);
    }
    return out;
}
