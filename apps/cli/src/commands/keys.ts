/** `akoso key`: create, list and revoke API keys for the CLI and scripts. */

import { parseArgs } from 'node:util';
import { newCliAuth } from '../auth';
import { usageError, withDatabase } from '../context';
import { output } from '../output';

const USAGE = `usage:
  akoso key new [--name N]
  akoso key list
  akoso key revoke <id>`;

async function create(argv: string[]): Promise<number> {
    const { values } = parseArgs({
        args: argv,
        options: { name: { type: 'string' } },
    });
    await withDatabase(async (db) => {
        const auth = newCliAuth(db);
        const key = await auth.admin.createApiKey({ name: values.name });
        output.log(`Created API key "${key.name ?? 'api key'}"`);
        output.log(`  id   ${key.id}`);
        output.log(`  key  ${key.key}`);
        output.log('Store it now; the key will not be shown again.');
    });
    return 0;
}

function list(): number {
    withDatabase((db) => {
        const keys = newCliAuth(db).admin.listApiKeys();
        if (!keys.length) {
            output.log('No API keys yet.');
            return;
        }
        for (const key of keys) {
            const owner = key.userEmail ?? key.userName ?? key.userId;
            const status = key.enabled ? 'active' : 'disabled';
            const used = key.lastRequest ? `  last used ${key.lastRequest}` : '';
            output.log(`${key.id}  ${key.name ?? 'api key'}  ${owner}  ${status}  created ${key.createdAt}${used}`);
        }
    });
    return 0;
}

async function revoke(argv: string[]): Promise<number> {
    const id = argv[0];
    if (!id) throw usageError('usage: akoso key revoke <id>');
    await withDatabase(async (db) => {
        await newCliAuth(db).admin.revokeApiKey(id);
        output.log(`Revoked API key ${id}`);
    });
    return 0;
}

export async function key(argv: string[]): Promise<number> {
    const [sub, ...rest] = argv;
    switch (sub) {
        case 'new':
            return create(rest);
        case 'list':
            return list();
        case 'revoke':
            return revoke(rest);
        default:
            throw usageError(`unknown key command: ${sub ?? '(none)'}\n\n${USAGE}`);
    }
}
