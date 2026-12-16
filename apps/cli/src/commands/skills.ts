/** `akoso skills`: list the shared library and repo skills, add a skill folder/git URL, remove a shared skill. */

import { parseArgs } from 'node:util';
import { listProjects } from '@akoso/config';
import { newSkillsService, type Skill } from '@akoso/core';
import { resolveProject, usageError, withDatabase } from '../context';
import { output } from '../output';

const USAGE = `Usage: akoso skills <command> [options]

  list [-p PROJECT] [--json]              List shared and repo SKILL.md folders
  add <path|git-url> [--name N] [--force] [--json]
                                          Copy/clone a skill into <config>/skills/
  remove <name> [--json]                  Remove a skill from the shared library`;

function printList(skills: Skill[]): void {
    if (!skills.length) {
        output.log('No skills found. Add one with `akoso skills add <path|git url>`.');
        return;
    }
    const width = Math.max(...skills.map((skill) => skill.name.length));
    for (const skill of skills) {
        const where = skill.source === 'repo' ? `repo:${skill.project ?? ''}` : 'shared';
        const overridden = skill.overriddenBy?.length ? `  (overridden in ${skill.overriddenBy.join(', ')})` : '';
        const description = skill.description ? `  ${skill.description}` : '';
        output.log(`${skill.name.padEnd(width)}  ${where.padEnd(12)}  ${skill.path}${overridden}${description}`);
    }
}

export function skills(argv: string[]): number {
    const [sub, ...rest] = argv;
    if (!sub || sub === 'help' || sub === '--help' || sub === '-h') {
        output.log(USAGE);
        return sub ? 0 : 2;
    }
    if (sub === 'list') {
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
        const skillsList = withDatabase((db) => {
            const projects = values.project
                ? [
                      (() => {
                          const resolved = resolveProject(db, values.project);
                          return { name: resolved.project, path: resolved.repo };
                      })(),
                  ]
                : listProjects(db).map((row) => ({ name: row.name, path: row.path }));
            return newSkillsService().list({ projects });
        });
        if (values.json) output.log(JSON.stringify(skillsList, null, 2));
        else printList(skillsList);
        return 0;
    }
    if (sub === 'add') {
        const { values, positionals } = parseArgs({
            args: rest,
            options: {
                name: { type: 'string' },
                force: { type: 'boolean' },
                json: { type: 'boolean' },
                help: { type: 'boolean', short: 'h' },
            },
            allowPositionals: true,
        });
        if (values.help) {
            output.log(USAGE);
            return 0;
        }
        const source = positionals[0];
        if (!source) throw usageError(USAGE);
        const installed = newSkillsService().add({ source, name: values.name, force: values.force });
        if (values.json) output.log(JSON.stringify(installed, null, 2));
        else output.log(`Added skill "${installed.name}" to ${installed.path}`);
        return 0;
    }
    if (sub === 'remove') {
        const { values, positionals } = parseArgs({
            args: rest,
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
        const name = positionals[0];
        if (!name) throw usageError(USAGE);
        const removed = newSkillsService().remove(name);
        if (values.json) output.log(JSON.stringify(removed, null, 2));
        else output.log(`Removed skill "${removed.name}" from ${removed.path}`);
        return 0;
    }
    throw usageError(`unknown skills command "${sub}"\n\n${USAGE}`);
}
