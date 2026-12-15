import { parseArgs } from 'node:util';
import { initProject, listProjects, registerProject, unregisterProject } from '@alakoso/config';
import { UsageError, withDatabase } from '../context';

export function init(argv: string[]): number {
    const { values, positionals } = parseArgs({
        args: argv,
        options: { name: { type: 'string' } },
        allowPositionals: true,
    });
    const result = withDatabase((db) => initProject(db, positionals[0] ?? '.', values.name));
    const { config } = result;
    if (result.importedFromAroom) console.log('Imported .agent/config.json from aroom (left in place).');
    console.log(`${result.created ? 'Initialised' : 'Registered'} ${result.project.name} at ${result.project.path}`);
    console.log(`  base branch  ${config.base_branch}`);
    console.log(`  tasks        ${config.tasks.source}${config.tasks.file ? ` (${config.tasks.file})` : ''}`);
    console.log(`  checks       ${config.commands.checks.join(', ') || 'none detected'}`);
    console.log(`  preview      ${config.preview.command || 'none'}`);
    for (const note of result.notes) console.log(`  ${note}`);
    if (result.created || result.importedFromAroom) {
        console.log('\nCommit the config before the first run (merges need a clean base):');
        console.log(
            '  git add .alakoso .gitignore .gitattributes .editorconfig && git commit -m "chore: add alakoso config"'
        );
    }
    return 0;
}

function register(argv: string[], mode: 'managed' | 'track'): number {
    const { values, positionals } = parseArgs({
        args: argv,
        options: { name: { type: 'string' } },
        allowPositionals: true,
    });
    const path = positionals[0];
    if (!path) throw new UsageError(`usage: alakoso ${mode === 'track' ? 'track' : 'add'} <path> [--name NAME]`);
    const row = withDatabase((db) => registerProject(db, path, values.name, mode));
    console.log(`${mode === 'track' ? 'Tracking (read-only)' : 'Registered'} ${row.name} at ${row.path}`);
    return 0;
}

export const add = (argv: string[]) => register(argv, 'managed');
export const track = (argv: string[]) => register(argv, 'track');

export function remove(argv: string[]): number {
    const name = argv[0];
    if (!name) throw new UsageError('usage: alakoso remove <project>');
    if (!withDatabase((db) => unregisterProject(db, name))) throw new UsageError(`unknown project: ${name}`, 1);
    console.log(`Removed ${name} (the repo itself is untouched)`);
    return 0;
}

export function projects(argv: string[]): number {
    const { values } = parseArgs({ args: argv, options: { json: { type: 'boolean' } } });
    const rows = withDatabase((db) => listProjects(db));
    if (values.json) {
        console.log(JSON.stringify(rows, null, 2));
        return 0;
    }
    if (!rows.length) {
        console.log('No projects yet. Run `alakoso init` inside a git repo.');
        return 0;
    }
    const width = Math.max(...rows.map((r) => r.name.length));
    for (const row of rows)
        console.log(`${row.name.padEnd(width)}  ${row.mode === 'track' ? 'track  ' : 'managed'}  ${row.path}`);
    return 0;
}
