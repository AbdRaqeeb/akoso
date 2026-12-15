/**
 * A push-based async queue: adapters `push` events as they happen and the
 * caller reads them with `for await`. Handy for writing `start()`.
 */
export class EventChannel<T> implements AsyncIterable<T> {
    private items: T[] = [];
    private waiters: ((r: IteratorResult<T>) => void)[] = [];
    private closed = false;

    push(item: T): void {
        if (this.closed) return;
        const waiter = this.waiters.shift();
        if (waiter) waiter({ value: item, done: false });
        else this.items.push(item);
    }

    close(): void {
        this.closed = true;
        for (const waiter of this.waiters.splice(0)) waiter({ value: undefined, done: true });
    }

    [Symbol.asyncIterator](): AsyncIterator<T> {
        return {
            next: () => {
                const item = this.items.shift();
                if (item !== undefined) return Promise.resolve({ value: item, done: false });
                if (this.closed) return Promise.resolve({ value: undefined, done: true });
                return new Promise((resolve) => this.waiters.push(resolve));
            },
        };
    }
}
