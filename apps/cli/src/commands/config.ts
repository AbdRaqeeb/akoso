import { parseArgs } from 'node:util';
import { getPath, parseCliValue, setConfigKey } from '@akoso/config';
import { type ConfigHistoryEntry, newConfigHistoryService } from '@akoso/core';
import { resolveProject, usageError, withDatabase } from '../context';
import { output } from '../output';

const USAGE = `usage:
  akoso config <project> [key] [value]
  akoso config history [-p project] [--json]
  akoso config rollback <id> [--json]`;

function historyLine(entry: ConfigHistoryEntry): string {
    const when = entry.createdAt.replace('T', ' ').slice(0, 19);
    const project = entry.project ?? 'global';
    const action = entry.action ? ` — ${entry.action}` : '';
    return `${String(entry.id).padStart(4)}  ${when}  ${(entry.who ?? '-').padEnd(12)} ${entry.target.padEnd(8)} ${project.padEnd(12)} ${entry.path}${action}`;
}

function historyCommand(argv: string[]): number {
    const { values } = parseArgs({
        args: argv,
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
        const service = newConfigHistoryService({ db });
        let project: string | undefined;
        if (values.project) {
            const row = db.query('SELECT name FROM projects WHERE name = ?').get(values.project) as {
                name: string;
            } | null;
            if (!row) throw usageError(`unknown project: ${values.project}`);
            project = row.name;
        }
        const entries = service.list({ ...(project ? { project } : {}), limit: 100 });
        if (values.json) {
            output.log(JSON.stringify(entries, null, 2));
            return 0;
        }
        if (!entries.length) {
            output.log('No config history.');
            return 0;
        }
        for (const entry of entries) {
            output.log(historyLine(entry));
            if (entry.message) output.log(`      ${entry.message}`);
            const preview = entry.diff.split('\n').filter(Boolean).slice(0, 8);
            for (const line of preview) output.log(`      ${line}`);
        }
        return 0;
    });
}

function rollbackCommand(argv: string[]): number {
    const { values, positionals } = parseArgs({
        args: argv,
        options: {
            json: { type: 'boolean' },
            help: { type: 'boolean', short: 'h' },
        },
        allowPositionals: true,
    });
    if (values.help) {
        output.log(USAGE);
        return 0;
    }
    const id = Number(positionals[0]);
    if (!Number.isInteger(id) || id <= 0) {
        throw usageError('config history id must be a positive number');
    }
    return withDatabase((db) => {
        const service = newConfigHistoryService({ db });
        const result = service.rollback(id, 'cli');
        if (values.json) {
            output.log(JSON.stringify(result, null, 2));
            return 0;
        }
        const project = result.restored.project ? ` in ${result.restored.project}` : '';
        output.log(
            `Rolled back #${id} (${result.restored.target} ${result.restored.path}${project}). Recorded history #${result.entry.id}.`
        );
        return 0;
    });
}

/** akoso config <project> [key] [value] | history [-p] | rollback <id> */
export function config(argv: string[]): number {
    if (argv[0] === 'history') return historyCommand(argv.slice(1));
    if (argv[0] === 'rollback') return rollbackCommand(argv.slice(1));
    if (argv[0] === '--help' || argv[0] === '-h' || argv[0] === 'help') {
        output.log(USAGE);
        return 0;
    }
    const [name, key, raw] = argv;
    if (!name) throw usageError(USAGE);
    return withDatabase((db) => {
        const project = resolveProject(db, name);
        if (!key) {
            const { repo: _repo, ...shown } = project;
            output.log(JSON.stringify(shown, null, 2));
            return 0;
        }
        if (raw === undefined) {
            const value = getPath(project, key);
            if (value === undefined) throw usageError(`no such key: ${key}`, 1);
            output.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
            return 0;
        }
        const history = newConfigHistoryService({ db });
        const updated = setConfigKey(project.repo, key, parseCliValue(raw), {
            history,
            actor: 'cli',
            project: project.project,
            action: `set ${key}`,
        });
        output.log(`${key} = ${JSON.stringify(getPath(updated, key))}`);
        return 0;
    });
}
