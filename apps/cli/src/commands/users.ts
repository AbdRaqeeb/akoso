/** `akoso user`: add (invite), list, remove and reset-password for dashboard users. */

import { parseArgs } from 'node:util';
import { isInstanceAdmin } from '@akoso/core';
import { newCliAuth } from '../auth';
import { usageError, withDatabase } from '../context';
import { output } from '../output';

const USAGE = `usage:
  akoso user add <email> [--name N] [--admin]
  akoso user list
  akoso user remove <email>
  akoso user reset-password <email>`;

async function add(argv: string[]): Promise<number> {
    const { values, positionals } = parseArgs({
        args: argv,
        options: { name: { type: 'string' }, admin: { type: 'boolean' } },
        allowPositionals: true,
    });
    const email = positionals[0];
    if (!email) throw usageError('usage: akoso user add <email> [--name N] [--admin]');
    const admin = Boolean(values.admin);
    await withDatabase(async (db) => {
        const auth = newCliAuth(db, { printEmail: true });
        if (auth.admin.needsSetup() && !admin) {
            throw usageError('no admin exists yet; create the first admin with --admin or finish setup in `akoso ui`');
        }
        const invite = await auth.admin.createInvite({ email, name: values.name, admin });
        output.log(`Invited ${invite.email} as ${invite.admin ? 'admin' : 'user'} (link expires ${invite.expiresAt}).`);
    });
    return 0;
}

function list(): number {
    withDatabase((db) => {
        const auth = newCliAuth(db);
        const users = auth.admin.users();
        const invites = auth.admin.pendingInvites();
        if (!users.length && !invites.length) {
            output.log('No users yet. Run `akoso user add <email> --admin` or finish setup in `akoso ui`.');
            return;
        }
        for (const user of users) {
            const role = isInstanceAdmin(user) ? 'admin' : 'user';
            const name = user.name ? `  (${user.name})` : '';
            output.log(`${user.email}  ${role}${name}`);
        }
        if (invites.length) {
            output.log('Pending invites:');
            for (const invite of invites) {
                const name = invite.name ? `  (${invite.name})` : '';
                output.log(`  ${invite.email}  ${invite.admin ? 'admin' : 'user'}${name}  expires ${invite.expiresAt}`);
            }
        }
    });
    return 0;
}

async function remove(argv: string[]): Promise<number> {
    const email = argv[0];
    if (!email) throw usageError('usage: akoso user remove <email>');
    await withDatabase(async (db) => {
        const auth = newCliAuth(db);
        await auth.admin.removeUser(email);
        output.log(`Removed ${email}`);
    });
    return 0;
}

async function resetPassword(argv: string[]): Promise<number> {
    const email = argv[0];
    if (!email) throw usageError('usage: akoso user reset-password <email>');
    await withDatabase(async (db) => {
        const auth = newCliAuth(db, { printEmail: true });
        const link = await auth.admin.createPasswordResetToken(email);
        output.log(`Reset link for ${link.email} created (expires ${link.expiresAt}).`);
    });
    return 0;
}

export async function user(argv: string[]): Promise<number> {
    const [sub, ...rest] = argv;
    switch (sub) {
        case 'add':
            return add(rest);
        case 'list':
            return list();
        case 'remove':
            return remove(rest);
        case 'reset-password':
            return resetPassword(rest);
        default:
            throw usageError(`unknown user command: ${sub ?? '(none)'}\n\n${USAGE}`);
    }
}
