import type { AlakosoEvent, EventOf, EventType } from '@alakoso/plugin-sdk';

type Handler = (event: AlakosoEvent) => void | Promise<void>;

/**
 * In-process event bus. A failing handler is reported through `onError` and
 * never stops the others or the code that emitted the event.
 */
export function newEventBus(onError: (error: unknown, event: AlakosoEvent) => void = () => {}): EventBus {
    return new EventBus(onError);
}

export class EventBus {
    private handlers = new Map<EventType, Set<Handler>>();

    constructor(private onError: (error: unknown, event: AlakosoEvent) => void = () => {}) {}

    on<T extends EventType>(type: T, handler: (event: EventOf<T>) => void | Promise<void>): () => void {
        let set = this.handlers.get(type);
        if (!set) {
            set = new Set();
            this.handlers.set(type, set);
        }
        const h = handler as Handler;
        set.add(h);
        return () => set.delete(h);
    }

    /** Run every handler; resolves when all have settled. */
    async emit(event: AlakosoEvent): Promise<void> {
        const set = this.handlers.get(event.type);
        if (!set) return;
        await Promise.all(
            [...set].map(async (handler) => {
                try {
                    await handler(event);
                } catch (error) {
                    this.onError(error, event);
                }
            })
        );
    }
}
