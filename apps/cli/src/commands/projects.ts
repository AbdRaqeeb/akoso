import { parseArgs } from 'node:util';
import { initProject, listProjects, registerProject, renameProject, unregisterProject } from '@akoso/config';
import { isInstanceAdmin } from '@akoso/core';
import type { Database } from '@akoso/db';
import { cliAccess } from '../auth';
import { usageError, withDatabase } from '../context';
import { output } from '../output';

/** Put a newly registered project in the admin's default workspace and make the admin its owner. */
function claimProject(db: Database, project: string): void {
    const access = cliAccess(db);
    const admin = access.users().find(isInstanceAdmin);
    if (!admin) return; // no admin yet: setup claims unowned projects once the admin exists
    access.ensureDefaultWorkspace(admin);
    access.assignProjectOwner(project, admin.id, admin.id);
}

export function init(argv: string[]): number {
    const { values, positionals } = parseArgs({
        args: argv,
        options: { name: { type: 'string' } },
        allowPositionals: true,
    });
    const result = withDatabase((db) => {
        const registered = initProject(db, positionals[0] ?? '.', values.name);
        claimProject(db, registered.project.name);
        return registered;
    });
    const { config } = result;
    if (result.importedFromAroom) output.log('Imported .agent/config.json from aroom (left in place).');
    output.log(`${result.created ? 'Initialised' : 'Registered'} ${result.project.name} at ${result.project.path}`);
    output.log(`  base branch  ${config.base_branch}`);
    output.log(`  tasks        ${config.tasks.source}${config.tasks.file ? ` (${config.tasks.file})` : ''}`);
    output.log(`  checks       ${config.commands.checks.join(', ') || 'none detected'}`);
    output.log(`  preview      ${config.preview.command || 'none'}`);
    for (const note of result.notes) output.log(`  ${note}`);
    if (result.created || result.importedFromAroom) {
        output.log('\nCommit the config before the first run (merges need a clean base):');
        output.log(
            '  git add .akoso .gitignore .gitattributes .editorconfig && git commit -m "chore: add akoso config"'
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
    if (!path) throw usageError(`usage: akoso ${mode === 'track' ? 'track' : 'add'} <path> [--name NAME]`);
    const row = withDatabase((db) => {
        const registered = registerProject(db, path, values.name, mode);
        claimProject(db, registered.name);
        return registered;
    });
    output.log(`${mode === 'track' ? 'Tracking (read-only)' : 'Registered'} ${row.name} at ${row.path}`);
    return 0;
}

export const add = (argv: string[]) => register(argv, 'managed');
export const track = (argv: string[]) => register(argv, 'track');

export function remove(argv: string[]): number {
    const name = argv[0];
    if (!name) throw usageError('usage: akoso remove <project>');
    if (!withDatabase((db) => unregisterProject(db, name))) throw usageError(`unknown project: ${name}`, 1);
    output.log(`Removed ${name} (the repo itself is untouched)`);
    return 0;
}

export function projects(argv: string[]): number {
    const { values } = parseArgs({ args: argv, options: { json: { type: 'boolean' } } });
    const rows = withDatabase((db) => listProjects(db));
    if (values.json) {
        output.log(JSON.stringify(rows, null, 2));
        return 0;
    }
    if (!rows.length) {
        output.log('No projects yet. Run `akoso init` inside a git repo.');
        return 0;
    }
    const width = Math.max(...rows.map((r) => r.name.length));
    for (const row of rows)
        output.log(`${row.name.padEnd(width)}  ${row.mode === 'track' ? 'track  ' : 'managed'}  ${row.path}`);
    return 0;
}

export function rename(argv: string[]): number {
    const [from, to] = argv;
    if (!from || !to) throw usageError('usage: akoso rename <project> <new-name>');
    const result = withDatabase((db) => renameProject(db, from, to));
    output.log(`Renamed ${from} to ${result.project.name}`);
    if (result.configCommitted) output.log('  committed the new name in .akoso/config.json');
    return 0;
}
