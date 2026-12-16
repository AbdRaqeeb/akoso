/** Dashboard panel metadata: placements, URL normalisation and validation. */

export const PLUGIN_PANEL_PLACEMENTS = ['overview', 'card', 'project'] as const;
export type PanelPlacement = (typeof PLUGIN_PANEL_PLACEMENTS)[number];

export interface PluginPanel {
    id: string;
    title: string;
    placement: PanelPlacement;
    /** Route path served by the plugin, e.g. `/panels/overview`. Normalised to `/api/plugins/<id>/...`. */
    url: string;
}

const PLUGIN_ID = /^[a-z0-9][a-z0-9_-]*$/;
const PANEL_ID = /^[a-z0-9][a-z0-9_-]*$/;
const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

function hasUnsafeCharacters(value: string): boolean {
    for (const char of value) {
        const code = char.charCodeAt(0);
        if (code < 0x20 || code === 0x7f || char === '\\') return true;
    }
    return false;
}

export function isSafePluginId(id: unknown): id is string {
    return typeof id === 'string' && PLUGIN_ID.test(id);
}

export function isPanelPlacement(value: unknown): value is PanelPlacement {
    return typeof value === 'string' && (PLUGIN_PANEL_PLACEMENTS as readonly string[]).includes(value);
}

/**
 * Turn a plugin-declared panel path into the URL served under `/api/plugins/<id>/`.
 * Rejects schemes (`javascript:`), protocol-relative URLs and paths that escape the mount.
 */
export function pluginPanelUrl(pluginId: string, url: string): string {
    if (!isSafePluginId(pluginId)) {
        throw new Error(`invalid plugin id "${pluginId}": use lowercase letters, digits, - or _`);
    }
    const raw = url.trim();
    if (!raw) throw new Error('panel url is empty');
    if (
        raw.startsWith('//') ||
        hasUnsafeCharacters(raw) ||
        SCHEME.test(raw) ||
        (raw.startsWith('/api/plugins') && !raw.startsWith(`/api/plugins/${pluginId}/`))
    ) {
        throw new Error(`panel url "${url}" must be a path served by plugin ${pluginId}`);
    }
    const prefix = `/api/plugins/${pluginId}/`;
    const candidate = raw.startsWith(prefix) ? raw : `${prefix}${raw.replace(/^\/+/, '')}`;
    const base = 'http://akoso.invalid';
    let parsed: URL;
    try {
        parsed = new URL(candidate, base);
    } catch {
        throw new Error(`panel url "${url}" is not a valid URL path`);
    }
    if (parsed.origin !== base || !parsed.pathname.startsWith(prefix)) {
        throw new Error(`panel url "${url}" must stay under ${prefix}`);
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

/** Validate and normalise a plugin's panel list. Throws a clear error naming the plugin and panel. */
export function validatePluginPanels(pluginId: string, panels: unknown): PluginPanel[] {
    if (!isSafePluginId(pluginId)) {
        throw new Error(`invalid plugin id "${pluginId}": use lowercase letters, digits, - or _`);
    }
    if (panels === undefined) return [];
    if (!Array.isArray(panels)) throw new Error(`plugin ${pluginId} panels must be an array`);
    const seen = new Set<string>();
    return panels.map((entry, index) => {
        if (!entry || typeof entry !== 'object') {
            throw new Error(`plugin ${pluginId} panel #${index + 1} must be an object`);
        }
        const panel = entry as Record<string, unknown>;
        const id = typeof panel.id === 'string' ? panel.id.trim() : '';
        if (!PANEL_ID.test(id)) {
            throw new Error(
                `plugin ${pluginId} panel #${index + 1} needs an id matching ${PANEL_ID} (got ${JSON.stringify(panel.id)})`
            );
        }
        if (seen.has(id)) throw new Error(`plugin ${pluginId} has duplicate panel id "${id}"`);
        seen.add(id);
        const title = typeof panel.title === 'string' ? panel.title.trim() : '';
        if (!title) throw new Error(`plugin ${pluginId} panel "${id}" needs a non-empty title`);
        if (!isPanelPlacement(panel.placement)) {
            throw new Error(
                `plugin ${pluginId} panel "${id}" placement must be one of ${PLUGIN_PANEL_PLACEMENTS.join(', ')}`
            );
        }
        if (typeof panel.url !== 'string') {
            throw new Error(`plugin ${pluginId} panel "${id}" needs a url string`);
        }
        let url: string;
        try {
            url = pluginPanelUrl(pluginId, panel.url);
        } catch (error) {
            throw new Error(
                `plugin ${pluginId} panel "${id}": ${error instanceof Error ? error.message : String(error)}`
            );
        }
        return { id, title, placement: panel.placement, url };
    });
}
