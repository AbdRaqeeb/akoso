/** In-process event bus: a failing handler is reported and never stops the others. */

import type { AkosoEvent, EventOf, EventType } from '@akoso/plugin-sdk';
import type { EventBus } from './types/events';

export function newEventBus(onError: (error: unknown, event: AkosoEvent) => void = () => {}): EventBus {
    const handlers = new Map<EventType, Set<(event: AkosoEvent) => void | Promise<void>>>();

    function on<T extends EventType>(type: T, handler: (event: EventOf<T>) => void | Promise<void>): () => void {
        let set = handlers.get(type);
        if (!set) {
            set = new Set();
            handlers.set(type, set);
        }
        const h = handler as (event: AkosoEvent) => void | Promise<void>;
        set.add(h);
        return () => set.delete(h);
    }

    async function emit(event: AkosoEvent): Promise<void> {
        const set = handlers.get(event.type);
        if (!set) return;
        await Promise.all(
            [...set].map(async (handler) => {
                try {
                    await handler(event);
                } catch (error) {
                    onError(error, event);
                }
            })
        );
    }

    return { on, emit };
}
