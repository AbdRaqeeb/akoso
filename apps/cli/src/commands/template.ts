/** `akoso template`: export a project's secret-free team template or import one from a file/stdin. */

import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
    exportProjectTemplate,
    importProjectTemplate,
    newConfigHistoryService,
    parseProjectTemplate,
    type TemplateImportResult,
} from '@akoso/core';
import { appError } from '@akoso/shared';
import { resolveProject, usageError, withDatabase } from '../context';
import { output } from '../output';

const USAGE = `Usage: akoso template <command> [options]

  export [-p PROJECT]                 Print the project template JSON (agents, skills,
                                      routines, policy, budgets; never secrets)
  import <file|-> [-p PROJECT] [--json]
                                      Import a template file (or stdin with -) into a project

Examples:
  akoso template export -p my-project > team.json
  akoso template import team.json -p new-project`;

async function readInput(file: string): Promise<string> {
    if (file === '-') {
        const chunks: Buffer[] = [];
        for await (const chunk of process.stdin) {
            chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk as Uint8Array));
        }
        return Buffer.concat(chunks).toString('utf8');
    }
    try {
        return readFileSync(file, 'utf8');
    } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw appError('template/invalid', `could not read template file ${file}: ${detail}`);
    }
}

function printSummary(project: string, result: TemplateImportResult): void {
    const routineParts = [
        result.routines.created.length ? `created ${result.routines.created.join(', ')}` : '',
        result.routines.updated.length ? `updated ${result.routines.updated.join(', ')}` : '',
    ].filter(Boolean);
    output.log(`Imported template into ${project}:`);
    output.log(`  agents    ${result.counts.agents}${result.agents.length ? ` (${result.agents.join(', ')})` : ''}`);
    output.log(`  skills    ${result.counts.skills}${result.skills.length ? ` (${result.skills.join(', ')})` : ''}`);
    output.log(`  routines  ${result.counts.routines}${routineParts.length ? ` (${routineParts.join('; ')})` : ''}`);
    output.log(`  policy    ${result.counts.policy} label${result.counts.policy === 1 ? '' : 's'}`);
    output.log(
        `  budgets   ${result.counts.budgets}${
            result.budgets.length
                ? ` (${result.budgets.map((budget) => `${budget.scope} ${budget.target}: $${budget.monthlyCapUsd.toFixed(2)}`).join('; ')})`
                : ''
        }`
    );
}

export async function template(argv: string[]): Promise<number> {
    const [sub, ...rest] = argv;
    if (!sub || sub === 'help' || sub === '--help' || sub === '-h') {
        output.log(USAGE);
        return sub ? 0 : 2;
    }
    if (sub === 'export') {
        const { values } = parseArgs({
            args: rest,
            options: {
                project: { type: 'string', short: 'p' },
                help: { type: 'boolean', short: 'h' },
            },
            allowPositionals: false,
        });
        if (values.help) {
            output.log(USAGE);
            return 0;
        }
        return withDatabase((db) => {
            const project = resolveProject(db, values.project);
            const exported = exportProjectTemplate({
                db,
                project: { name: project.project, path: project.repo },
            });
            output.log(JSON.stringify(exported, null, 2));
            return 0;
        });
    }
    if (sub === 'import') {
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
        const file = positionals[0];
        if (!file || positionals.length > 1) throw usageError(USAGE);
        const text = await readInput(file);
        let parsed: unknown;
        try {
            parsed = JSON.parse(text);
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            throw appError('template/invalid', `template file ${file} is not valid JSON: ${detail}`);
        }
        parseProjectTemplate(parsed);
        return withDatabase((db) => {
            const project = resolveProject(db, values.project);
            const history = newConfigHistoryService({ db });
            const result = importProjectTemplate({
                db,
                project: { name: project.project, path: project.repo },
                template: parsed,
                history,
                actor: 'cli',
                action: 'import template',
                message: `imported template from ${file}`,
            });
            if (values.json) {
                output.log(JSON.stringify(result, null, 2));
            } else {
                printSummary(project.project, result);
            }
            return 0;
        });
    }
    throw usageError(`unknown template command "${sub}"\n\n${USAGE}`);
}
