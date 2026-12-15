import { streamSSE } from 'hono/streaming';
import type { Router, Server } from '../types';

export function changesHttpService(server: Server) {
    function registerChangesRoutes(router: Router) {
        router.get('/changes', (c) =>
            streamSSE(c, async (stream) => {
                let open = true;
                const unsubscribe = server.feed.subscribe((version) => {
                    void stream.writeSSE({ event: 'change', data: String(version) });
                });
                stream.onAbort(() => {
                    open = false;
                    unsubscribe();
                });
                await stream.writeSSE({ event: 'hello', data: String(server.feed.version) });
                // Keep the connection alive through proxies.
                while (open) {
                    await stream.sleep(20_000);
                    if (open) await stream.writeSSE({ event: 'ping', data: '' });
                }
            })
        );
    }

    return { registerChangesRoutes };
}
