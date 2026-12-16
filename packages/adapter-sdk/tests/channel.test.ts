import { describe, expect, test } from 'bun:test';
import { newEventChannel } from '../src';

describe('event channel', () => {
    test('pushes items in order and ends the iterator', async () => {
        const channel = newEventChannel<number>();
        const seen: number[] = [];
        const reader = (async () => {
            for await (const n of channel) seen.push(n);
        })();
        channel.push(1);
        channel.push(2);
        channel.end();
        await reader;
        expect(seen).toEqual([1, 2]);
    });

    test('a failed channel rejects the next read', async () => {
        const channel = newEventChannel<string>();
        const next = channel[Symbol.asyncIterator]().next();
        channel.fail(new Error('boom'));
        await expect(next).rejects.toThrow('boom');
        await expect(channel[Symbol.asyncIterator]().next()).rejects.toThrow('boom');
    });
});
