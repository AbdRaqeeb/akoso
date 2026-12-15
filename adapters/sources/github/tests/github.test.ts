import { expect, test } from 'bun:test';
import { toTask } from '../src';

test('maps a gh issue to a task', () => {
    const task = toTask(
        {
            number: 42,
            title: 'Add  rate limiting',
            body: 'Limit login.\n- [ ] Accept: 5 tries per minute\nAcceptance: returns 429\n',
            url: 'https://github.com/me/repo/issues/42',
            labels: [{ name: 'agent' }, { name: 'api' }],
        },
        3
    );
    expect(task).toEqual({
        key: '#42',
        title: 'Add rate limiting',
        body: 'Limit login.\n- [ ] Accept: 5 tries per minute\nAcceptance: returns 429',
        acceptance: ['5 tries per minute', 'returns 429'],
        state: 'open',
        position: 3,
        ref: 'https://github.com/me/repo/issues/42',
        labels: ['agent', 'api'],
    });
});
