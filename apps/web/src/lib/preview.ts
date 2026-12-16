/** Build a preview URL that uses the dashboard's host, so it works from a phone on the same network. */

import type { PreviewState } from './types';

export function previewOpenUrl(status: Pick<PreviewState, 'url' | 'port'>, hostname: string): string {
    const port = status.port;
    if (!status.url && !port) return '';
    let url: URL;
    try {
        url = new URL(status.url || `http://localhost${port ? `:${port}` : ''}`);
    } catch {
        return status.url;
    }
    if (hostname) {
        const host = hostname.includes(':') && !hostname.startsWith('[') ? `[${hostname}]` : hostname;
        try {
            url.hostname = host;
        } catch {
            // keep the configured hostname
        }
    }
    if (port) url.port = String(port);
    return url.toString();
}
