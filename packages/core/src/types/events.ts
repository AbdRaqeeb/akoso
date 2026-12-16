import type { AkosoEvent, EventOf, EventType } from '@akoso/plugin-sdk';

export type EventHandler = (event: AkosoEvent) => void | Promise<void>;

/** In-process event bus: handlers are isolated; a failing one never stops the others. */
export interface EventBus {
    on<T extends EventType>(type: T, handler: (event: EventOf<T>) => void | Promise<void>): () => void;
    emit(event: AkosoEvent): Promise<void>;
}
