import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newAuth, newAuthAdmin } from '@akoso/auth';
import { newAccessRepository } from '@akoso/core';
import { openDb } from '@akoso/db';

const SECRET = 'test-secret-at-least-32-characters-long';
let root: string;
let env: Record<string, string>;
let dbFile: string;
let setupCodeFile: string;
const main = join(import.meta.dir, '..', 'src', 'main.ts');

beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-cli-auth-'));
    dbFile = join(root, 'cli.db');
    setupCodeFile = join(root, 'state', 'akoso', 'setup-code');
    const base = { ...(process.env as Record<string, string>) };
    delete base.AKOSO_TOKEN;
    delete base.AKOSO_AUTH_SECRET;
    delete base.BETTER_AUTH_SECRET;
    env = {
        ...base,
        XDG_CONFIG_HOME: join(root, 'config'),
        XDG_DATA_HOME: join(root, 'data'),
        XDG_STATE_HOME: join(root, 'state'),
        LOCALAPPDATA: join(root, 'local'),
        AKOSO_DB: dbFile,
    };
    mkdirSync(join(root, 'config', 'akoso'), { recursive: true });
    writeFileSync(
        join(root, 'config', 'akoso', 'settings.json'),
        JSON.stringify({
            version: 1,
            server: { base_url: 'http://127.0.0.1:4500', trusted_origins: [] },
            auth: { local_bypass: true, secret: SECRET },
        })
    );
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function cli(...args: string[]) {
    const proc = Bun.spawnSync(['bun', main, ...args], { env, cwd: root });
    return { code: proc.exitCode, out: proc.stdout.toString(), err: proc.stderr.toString() };
}

function git(repo: string, ...args: string[]) {
    Bun.spawnSync(['git', '-C', repo, ...args]);
}

function makeRepo(name: string): string {
    const repo = join(root, name);
    mkdirSync(repo, { recursive: true });
    git(root, 'init', '-q', '-b', 'main', repo);
    git(repo, '-c', 'user.email=t@e.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
    return repo;
}

function openAuth() {
    const db = openDb(dbFile);
    const bundle = newAuth({
        db,
        config: {
            server: { base_url: 'http://127.0.0.1:4500', trusted_origins: [] },
            auth: { local_bypass: true, secret: SECRET },
        },
        secret: SECRET,
        email: { send: async () => {} },
        setupCodeFile,
        env: {},
    });
    const admin = newAuthAdmin({
        db,
        bundle,
        setupCodeFile,
        legacyTokenFile: join(root, 'config', 'akoso', 'ui-token'),
    });
    return { db, admin };
}

async function createUserViaInvite(email: string, name: string): Promise<string> {
    const auth = openAuth();
    try {
        const invite = await auth.admin.createInvite({ email, name });
        const user = await auth.admin.acceptInvite({ token: invite.token, name, password: 'password123' });
        return user.id;
    } finally {
        auth.db.close(true);
    }
}

test('first admin invite claims earlier projects; later init/add assign owner and workspace', async () => {
    const early = makeRepo('early');
    expect(cli('init', early).code).toBe(0);
    let db = openDb(dbFile);
    let repo = newAccessRepository({ DB: db });
    expect(repo.projectWorkspaceId('early')).toBeNull();
    expect(repo.listMembers('early')).toEqual([]);
    db.close(true);

    const noAdmin = cli('user', 'add', 'someone@example.com');
    expect(noAdmin.code).toBe(2);
    expect(noAdmin.err).toContain('--admin');

    const invite = cli('user', 'add', 'ada@example.com', '--name', 'Ada', '--admin');
    expect(invite.code).toBe(0);
    expect(invite.out).toContain('http://127.0.0.1:4500/invite/');
    const token = invite.out.match(/http:\/\/127\.0\.0\.1:4500\/invite\/([A-Za-z0-9_-]+)/)?.[1] ?? '';
    expect(token.length).toBeGreaterThan(10);

    const auth = openAuth();
    try {
        const user = await auth.admin.acceptInvite({ token, name: 'Ada', password: 'password123' });
        expect(user.email).toBe('ada@example.com');
        expect(user.role).toBe('admin');
    } finally {
        auth.db.close(true);
    }

    db = openDb(dbFile);
    repo = newAccessRepository({ DB: db });
    const workspaceId = repo.projectWorkspaceId('early');
    expect(workspaceId).toBeTruthy();
    expect(repo.listMembers('early').map((m) => `${m.email}:${m.role}`)).toEqual(['ada@example.com:owner']);
    db.close(true);

    const later = makeRepo('later');
    expect(cli('init', later).code).toBe(0);
    const added = makeRepo('added');
    expect(cli('add', added).code).toBe(0);

    db = openDb(dbFile);
    repo = newAccessRepository({ DB: db });
    expect(repo.projectWorkspaceId('later')).toBe(workspaceId);
    expect(repo.projectWorkspaceId('added')).toBe(workspaceId);
    expect(repo.listMembers('later').map((m) => `${m.email}:${m.role}`)).toEqual(['ada@example.com:owner']);
    expect(repo.listMembers('added').map((m) => `${m.email}:${m.role}`)).toEqual(['ada@example.com:owner']);
    db.close(true);
});

test('user add, list, remove and reset-password', async () => {
    const added = cli('user', 'add', 'new@example.com', '--name', 'New Person');
    expect(added.code).toBe(0);
    expect(added.out).toContain('Invited new@example.com as user');
    const token = added.out.match(/http:\/\/127\.0\.0\.1:4500\/invite\/([A-Za-z0-9_-]+)/)?.[1] ?? '';
    expect(token.length).toBeGreaterThan(10);

    const pendingList = cli('user', 'list').out;
    expect(pendingList).toContain('ada@example.com  admin');
    expect(pendingList).toContain('new@example.com');
    expect(pendingList).toContain('Pending invites');

    const auth = openAuth();
    try {
        await auth.admin.acceptInvite({ token, name: 'New Person', password: 'password123' });
    } finally {
        auth.db.close(true);
    }

    const list = cli('user', 'list').out;
    expect(list).toContain('new@example.com  user');
    expect(list).not.toContain('Pending invites');

    const reset = cli('user', 'reset-password', 'new@example.com');
    expect(reset.code).toBe(0);
    expect(reset.out).toContain('http://127.0.0.1:4500/reset/');
    const resetToken = reset.out.match(/http:\/\/127\.0\.0\.1:4500\/reset\/([A-Za-z0-9_-]+)/)?.[1] ?? '';
    expect(resetToken.length).toBeGreaterThan(10);
    const resetAuth = openAuth();
    try {
        expect((await resetAuth.admin.resetTokenInfo(resetToken))?.email).toBe('new@example.com');
    } finally {
        resetAuth.db.close(true);
    }

    const unknownReset = cli('user', 'reset-password', 'ghost@example.com');
    expect(unknownReset.code).toBe(1);
    expect(unknownReset.err).toContain('no user with email');
    expect(unknownReset.err).not.toContain('    at ');

    const removed = cli('user', 'remove', 'new@example.com');
    expect(removed.code).toBe(0);
    expect(removed.out).toContain('Removed new@example.com');
    expect(cli('user', 'list').out).not.toContain('new@example.com');
    const removeMissing = cli('user', 'remove', 'new@example.com');
    expect(removeMissing.code).toBe(1);
    expect(removeMissing.err).toContain('no user');
});

test('access list, grant and revoke', async () => {
    await createUserViaInvite('viewer@example.com', 'Vera');

    const initial = cli('access', 'later');
    expect(initial.code).toBe(0);
    expect(initial.out).toContain('Ada <ada@example.com>  owner');

    const grant = cli('access', 'grant', 'later', 'viewer@example.com', 'viewer');
    expect(grant.code).toBe(0);
    expect(grant.out).toContain('Granted viewer@example.com viewer on later');
    const listed = cli('access', 'later').out;
    expect(listed).toContain('<viewer@example.com>  viewer');

    expect(cli('access', 'grant', 'later', 'viewer@example.com', 'member').code).toBe(0);
    expect(cli('access', 'later').out).toContain('<viewer@example.com>  member');

    const ghost = cli('access', 'grant', 'later', 'ghost@example.com', 'viewer');
    expect(ghost.code).toBe(1);
    expect(ghost.err).toContain('no user ghost@example.com');
    expect(ghost.err).toContain('invite them first');

    const badRole = cli('access', 'grant', 'later', 'viewer@example.com', 'boss');
    expect(badRole.code).toBe(2);
    expect(badRole.err).toContain('role must be one of');

    const badProject = cli('access', 'grant', 'nope', 'viewer@example.com', 'viewer');
    expect(badProject.code).toBe(1);
    expect(badProject.err).toContain('no project nope');

    const revoke = cli('access', 'revoke', 'later', 'viewer@example.com');
    expect(revoke.code).toBe(0);
    expect(revoke.out).toContain('Revoked viewer@example.com from later');
    expect(cli('access', 'later').out).not.toContain('viewer@example.com');

    const again = cli('access', 'revoke', 'later', 'viewer@example.com');
    expect(again.code).toBe(1);
    expect(again.err).toContain('not a member');
});

test('key new, list and revoke', async () => {
    const created = cli('key', 'new', '--name', 'laptop');
    expect(created.code).toBe(0);
    expect(created.out).toContain('Created API key "laptop"');
    expect(created.out).toContain('will not be shown again');
    const lines = created.out.split('\n');
    const id = lines
        .find((line) => line.trim().startsWith('id '))
        ?.trim()
        .split(/\s+/)[1];
    const raw = lines
        .find((line) => line.trim().startsWith('key '))
        ?.trim()
        .split(/\s+/)[1];
    expect(id?.length).toBeGreaterThan(5);
    expect(raw?.length).toBeGreaterThan(20);

    const listed = cli('key', 'list').out;
    expect(listed).toContain(id ?? '');
    expect(listed).toContain('laptop');
    expect(listed).toContain('ada@example.com');

    const auth = openAuth();
    try {
        expect((await auth.admin.verifyApiKey(raw ?? ''))?.email).toBe('ada@example.com');
    } finally {
        auth.db.close(true);
    }

    const revoked = cli('key', 'revoke', id ?? '');
    expect(revoked.code).toBe(0);
    expect(revoked.out).toContain(`Revoked API key ${id}`);
    expect(cli('key', 'list').out).not.toContain(id ?? '');

    const missing = cli('key', 'revoke', id ?? '');
    expect(missing.code).toBe(1);
    expect(missing.err).toContain('no API key');
});
