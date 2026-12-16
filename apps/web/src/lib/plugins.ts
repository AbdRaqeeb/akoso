/** Pure helpers for rendering plugin dashboard panels in sandboxed iframes. */

import type { PanelPlacement, PluginPanelInfo } from './types';

/** Sandbox is deliberately minimal: scripts may run, but the frame keeps an opaque origin. */
export const PANEL_IFRAME_SANDBOX = 'allow-scripts';
export const PANEL_IFRAME_REFERRER_POLICY = 'no-referrer' as const;

export interface PanelUrlContext {
    project?: string;
    issue?: string;
}

function hasUnsafeCharacters(value: string): boolean {
    for (const char of value) {
        const code = char.charCodeAt(0);
        if (code < 0x20 || code === 0x7f || char === '\\') return true;
    }
    return false;
}

/** Filter panels to one placement. */
export function panelsForPlacement(panels: PluginPanelInfo[], placement: PanelPlacement): PluginPanelInfo[] {
    return panels.filter((panel) => panel.placement === placement);
}

/**
 * Validate a panel URL comes from `/api/plugins/...` and append the current
 * project/issue as query parameters. Returns `''` for unsafe URLs.
 */
export function buildPanelUrl(url: string, context: PanelUrlContext = {}): string {
    const raw = url.trim();
    if (!raw || raw.startsWith('//') || hasUnsafeCharacters(raw) || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) {
        return '';
    }
    const base = 'http://akoso.local';
    let parsed: URL;
    try {
        parsed = new URL(raw, base);
    } catch {
        return '';
    }
    if (parsed.origin !== base) return '';
    if (!parsed.pathname.startsWith('/api/plugins/')) return '';
    if (context.project) parsed.searchParams.set('project', context.project);
    if (context.issue) parsed.searchParams.set('issue', context.issue);
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

/** Attributes for a plugin panel iframe: sandboxed, no referrer, lazy loaded. */
export function panelIframeAttributes(): {
    sandbox: string;
    referrerPolicy: typeof PANEL_IFRAME_REFERRER_POLICY;
    loading: 'lazy';
} {
    return {
        sandbox: PANEL_IFRAME_SANDBOX,
        referrerPolicy: PANEL_IFRAME_REFERRER_POLICY,
        loading: 'lazy',
    };
}
