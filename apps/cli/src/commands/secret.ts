/** `akoso secret`: set (value on stdin only), list names/metadata, and remove project secrets. */

import { parseArgs } from 'node:util';
import { newSecretServiceFromDb, type SecretMetadata } from '@akoso/core';
import { resolveProject, usageError, withDatabase } from '../context';
import { output } from '../output';

const USAGE = `Usage: akoso secret <command> [options]

  set <NAME> [-p PROJECT] [--json]       Store or update a secret (value read from stdin)
  list [-p PROJECT] [--json]             List secret names and metadata (never values)
  remove <NAME> [-p PROJECT] [--json]    Remove a project secret

Secret values are read from stdin, never from command-line arguments:
  printf %s "$VALUE" | akoso secret set API_KEY -p my-project`;

async function readStdinValue(): Promise<string> {
    if (process.stdin.isTTY) {
        throw usageError(
            'akoso secret set reads the value from stdin; pipe it in, e.g. printf %s "$VALUE" | akoso secret set NAME'
        );
    }
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk as Uint8Array));
    }
    return Buffer.concat(chunks)
        .toString('utf8')
        .replace(/[\r\n]+$/, '');
}

function formatSecret(secret: SecretMetadata): string {
    const who = secret.updatedBy ? ` by ${secret.updatedBy}` : '';
    return `${secret.name}  updated ${secret.updatedAt}${who}`;
}

export async function secret(argv: string[]): Promise<number> {
    const [sub, ...rest] = argv;
    if (!sub || sub === 'help' || sub === '--help' || sub === '-h') {
        output.log(USAGE);
        return sub ? 0 : 2;
    }
    switch (sub) {
        case 'set': {
            const { values, positionals } = parseArgs({
                args: rest,
                options: {
                    project: { type: 'string', short: 'p' },
                    json: { type: 'boolean' },
                    help: { type: 'boolean', short: 'h' },
                },
                allowPositionals: true,
            });
            if (values.help) {
                output.log(USAGE);
                return 0;
            }
            if (!positionals[0]) throw usageError('usage: akoso secret set <NAME> [-p PROJECT]');
            if (positionals.length > 1) {
                throw usageError('akoso secret set reads the value from stdin, never from an argument');
            }
            const name = positionals[0];
            const value = await readStdinValue();
            return await withDatabase(async (db) => {
                const project = resolveProject(db, values.project).project;
                const service = newSecretServiceFromDb({ DB: db });
                const existed = service.list(project).some((item) => item.name === name.trim());
                const saved = await service.set({ project, name, value, actor: 'cli' });
                if (values.json) {
                    output.log(JSON.stringify(saved, null, 2));
                } else {
                    output.log(`${existed ? 'Updated' : 'Stored'} secret ${saved.name} in ${project}`);
                }
                return 0;
            });
        }
        case 'list': {
            const { values } = parseArgs({
                args: rest,
                options: {
                    project: { type: 'string', short: 'p' },
                    json: { type: 'boolean' },
                    help: { type: 'boolean', short: 'h' },
                },
                allowPositionals: false,
            });
            if (values.help) {
                output.log(USAGE);
                return 0;
            }
            return withDatabase((db) => {
                const project = resolveProject(db, values.project).project;
                const rows = newSecretServiceFromDb({ DB: db }).list(project);
                if (values.json) {
                    output.log(JSON.stringify(rows, null, 2));
                } else if (!rows.length) {
                    output.log(`No secrets for ${project}.`);
                } else {
                    for (const row of rows) output.log(formatSecret(row));
                }
                return 0;
            });
        }
        case 'remove': {
            const { values, positionals } = parseArgs({
                args: rest,
                options: {
                    project: { type: 'string', short: 'p' },
                    json: { type: 'boolean' },
                    help: { type: 'boolean', short: 'h' },
                },
                allowPositionals: true,
            });
            if (values.help) {
                output.log(USAGE);
                return 0;
            }
            if (positionals.length !== 1 || !positionals[0]) {
                throw usageError('usage: akoso secret remove <NAME> [-p PROJECT]');
            }
            const name = positionals[0];
            return withDatabase((db) => {
                const project = resolveProject(db, values.project).project;
                const service = newSecretServiceFromDb({ DB: db });
                const removed = service.remove(project, name);
                if (!removed) throw usageError(`no secret ${name.trim()} in ${project}`, 1);
                if (values.json) output.log(JSON.stringify({ removed: true, name: name.trim(), project }, null, 2));
                else output.log(`Removed secret ${name.trim()} from ${project}`);
                return 0;
            });
        }
        default:
            throw usageError(`unknown secret command: ${sub}\n\n${USAGE}`);
    }
}
