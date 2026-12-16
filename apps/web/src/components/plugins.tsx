/** Plugin dashboard panels rendered as sandboxed iframes in their placements. */

import { usePlugins } from '@/lib/hooks';
import { buildPanelUrl, panelIframeAttributes, panelsForPlacement } from '@/lib/plugins';
import type { PanelPlacement } from '@/lib/types';

export function PluginPanels({
    placement,
    project,
    issue,
    title = 'Plugins',
    className = 'mt-8',
}: {
    placement: PanelPlacement;
    project?: string;
    issue?: string;
    title?: string;
    className?: string;
}) {
    const query = usePlugins();
    const entries = panelsForPlacement(query.data?.panels ?? [], placement)
        .map((panel) => ({ panel, url: buildPanelUrl(panel.url, { project, issue }) }))
        .filter((entry) => entry.url !== '');
    if (!entries.length) return null;
    const iframe = panelIframeAttributes();
    return (
        <section aria-label={title} className={className}>
            <h2 className='mb-3 text-[15px] font-semibold text-ink'>{title}</h2>
            <div className='space-y-4'>
                {entries.map(({ panel, url }) => (
                    <div
                        key={`${panel.pluginId}:${panel.id}`}
                        className='overflow-hidden rounded-2xl border border-line bg-surface'
                    >
                        <div className='border-b border-line px-4 py-2 text-[13px] font-medium text-ink-2'>
                            {panel.title}
                        </div>
                        <iframe
                            title={`${panel.pluginName}: ${panel.title}`}
                            src={url}
                            sandbox={iframe.sandbox}
                            referrerPolicy={iframe.referrerPolicy}
                            loading={iframe.loading}
                            className='block h-56 w-full border-0 bg-transparent'
                        />
                    </div>
                ))}
            </div>
        </section>
    );
}
