import { afterEach, describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { newTestServer } from '../utils/server';

const servers: Array<Awaited<ReturnType<typeof newTestServer>>> = [];
async function start() {
    const server = await newTestServer({ localBypass: false });
    servers.push(server);
    return server;
}

afterEach(() => {
    for (const server of servers.splice(0)) {
        server.close();
        rmSync(server.dir, { recursive: true, force: true });
    }
});

describe('your account', () => {
    test('change your name', async () => {
        const server = await start();
        const sam = await server.createUser({ name: 'Sam', email: 'sam@example.com' });
        const h = { headers: { cookie: sam.cookie } };

        const res = await server.call('PATCH', `${server.baseURL}/api/me`, { name: '  Sam Lee ' }, h);
        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({ name: 'Sam Lee', email: 'sam@example.com' });
        expect((await server.call('GET', `${server.baseURL}/api/me`, undefined, h)).body.data.name).toBe('Sam Lee');

        expect((await server.call('PATCH', `${server.baseURL}/api/me`, { name: '  ' }, h)).status).toBe(400);
    });

    test('change your password: needs the current one, signs out other sessions', async () => {
        const server = await start();
        const sam = await server.createUser({ name: 'Sam', email: 'sam@example.com', password: 'first-password' });
        const other = await server.login('sam@example.com', 'first-password');
        const h = { headers: { cookie: sam.cookie } };
        const url = `${server.baseURL}/api/me/password`;

        const wrong = await server.call(
            'POST',
            url,
            { currentPassword: 'nope-nope', newPassword: 'second-password' },
            h
        );
        expect(wrong.status).toBe(403);
        const short = await server.call('POST', url, { currentPassword: 'first-password', newPassword: 'short' }, h);
        expect(short.status).toBe(400);
        const same = await server.call(
            'POST',
            url,
            { currentPassword: 'first-password', newPassword: 'first-password' },
            h
        );
        expect(same.status).toBe(400);

        const ok = await server.call(
            'POST',
            url,
            { currentPassword: 'first-password', newPassword: 'second-password' },
            h
        );
        expect(ok.status).toBe(200);

        // This session stays; the other one is signed out.
        expect((await server.call('GET', `${server.baseURL}/api/me`, undefined, h)).status).toBe(200);
        const otherMe = await server.call('GET', `${server.baseURL}/api/me`, undefined, {
            headers: { cookie: other },
        });
        expect(otherMe.status).toBe(401);

        await expect(server.login('sam@example.com', 'first-password')).rejects.toThrow();
        expect(await server.login('sam@example.com', 'second-password')).toBeTruthy();
    });

    test('signed out: 401', async () => {
        const server = await start();
        const res = await server.call('POST', `${server.baseURL}/api/me/password`, {
            currentPassword: 'x',
            newPassword: 'yyyyyyyy',
        });
        expect(res.status).toBe(401);
    });
});
