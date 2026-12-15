#!/usr/bin/env bun
/**
 * The `alakoso` command. Commands are added here as modules are ported from
 * aroom; see docs/PORTING.md.
 */

import { Registry } from '@alakoso/core';
import { dbInfo } from '@alakoso/db';
import mockRunner from '@alakoso/runner-mock';
import { findBash, setProcessTitle } from '@alakoso/shared';
import pkg from '../../../package.json';

const HELP = `Alákòóso ${pkg.version}: a coordinator for teams of coding agents

Usage: alakoso <command>

Commands:
  doctor      Check the database, runners and environment
  adapters    List runners and task sources
  --version   Print the version
`;

/** Built-in adapters, registered exactly like plugin-provided ones. */
function builtins(): Registry {
    const registry = new Registry();
    registry.registerRunner(mockRunner);
    return registry;
}

async function doctor(): Promise<number> {
    let ok = true;
    const kib = (n: number) => `${Math.round(n / 1024)} KiB`;
    const db = dbInfo();
    if (db.error) {
        ok = false;
        console.log(`database   ERROR ${db.path}: ${db.error}`);
    } else {
        console.log(`database   ${db.path} (schema v${db.version}, ${db.journal}, ${kib(db.sizeBytes)})`);
    }
    console.log(`bun        ${Bun.version} (${process.platform}-${process.arch})`);
    console.log(`git        ${Bun.which('git') ?? 'MISSING'}`);
    if (!Bun.which('git')) ok = false;
    try {
        console.log(`bash       ${Bun.which(findBash()) ?? findBash()}`);
    } catch (error) {
        ok = false;
        console.log(`bash       MISSING: ${error instanceof Error ? error.message : String(error)}`);
    }
    for (const runner of builtins().runners.values()) {
        const env = await runner.checkEnv();
        console.log(
            `${`runner`.padEnd(10)} ${runner.id}: ${env.ok ? 'ok' : 'NOT READY'} ${env.location ?? ''}`.trimEnd()
        );
        for (const problem of env.problems) console.log(`             ${problem}`);
    }
    return ok ? 0 : 1;
}

function adapters(): number {
    const registry = builtins();
    console.log('Runners');
    for (const r of registry.runners.values()) console.log(`  ${r.id.padEnd(12)} ${r.displayName}`);
    console.log('Task sources');
    if (registry.sources.size === 0) console.log('  (none yet)');
    for (const s of registry.sources.values()) console.log(`  ${s.id.padEnd(12)} ${s.displayName}`);
    return 0;
}

async function main(argv: string[]): Promise<number> {
    const [command] = argv;
    if (command && !command.startsWith('-')) setProcessTitle(command);
    switch (command) {
        case '--version':
        case '-v':
            console.log(`alakoso ${pkg.version}`);
            return 0;
        case 'doctor':
            return doctor();
        case 'adapters':
            return adapters();
        case undefined:
        case 'help':
        case '--help':
        case '-h':
            console.log(HELP);
            return 0;
        default:
            console.error(`unknown command: ${command}\n\n${HELP}`);
            return 2;
    }
}

process.exit(await main(process.argv.slice(2)));
