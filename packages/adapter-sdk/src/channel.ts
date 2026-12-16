/**
 * A push-based async queue: adapters `push` events as they happen and the
 * caller reads them with `for await`. Handy for writing `start()`.
 */

export interface EventChannel<T> extends AsyncIterable<T> {
    push(item: T): void;
    end(): void;
    fail(error: unknown): void;
    [Symbol.asyncIterator](): AsyncIterator<T>;
}

interface Waiter<T> {
    resolve: (result: IteratorResult<T>) => void;
    reject: (error: unknown) => void;
}

export function newEventChannel<T>(): EventChannel<T> {
    const items: T[] = [];
    const waiters: Waiter<T>[] = [];
    let closed = false;
    let failed = false;
    let failure: unknown;

    function push(item: T): void {
        if (closed) return;
        const waiter = waiters.shift();
        if (waiter) waiter.resolve({ value: item, done: false });
        else items.push(item);
    }

    function end(): void {
        if (closed) return;
        closed = true;
        for (const waiter of waiters.splice(0)) waiter.resolve({ value: undefined, done: true });
    }

    function fail(error: unknown): void {
        if (closed) return;
        failed = true;
        failure = error;
        closed = true;
        items.length = 0;
        for (const waiter of waiters.splice(0)) waiter.reject(error);
    }

    function asyncIterator(): AsyncIterator<T> {
        return {
            next: () => {
                if (failed) return Promise.reject(failure);
                if (items.length > 0) return Promise.resolve({ value: items.shift() as T, done: false });
                if (closed) return Promise.resolve({ value: undefined, done: true });
                return new Promise<IteratorResult<T>>((resolve, reject) => waiters.push({ resolve, reject }));
            },
        };
    }

    return {
        push,
        end,
        fail,
        [Symbol.asyncIterator]: asyncIterator,
    };
}
