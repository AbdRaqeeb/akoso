/** Helpers shared by runner adapters that write per-run MCP config files. */

import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** How to start `akoso mcp`: the compiled binary directly, or bun + the CLI entry from source. */
export function akosoMcpInvocation(): { command: string; args: string[] } {
    const exec = process.execPath;
    if (!/[\\/]bun(\.exe)?$/i.test(exec)) return { command: exec, args: ['mcp'] };
    const explicit = process.env.AKOSO_CLI_ENTRY?.trim();
    if (explicit) return { command: exec, args: [resolve(explicit), 'mcp'] };
    const argv1 = process.argv[1];
    if (argv1 && !argv1.startsWith('-') && /main\.(ts|js)$/i.test(argv1)) {
        return { command: exec, args: [resolve(argv1), 'mcp'] };
    }
    try {
        const local = fileURLToPath(new URL('../../../apps/cli/src/main.ts', import.meta.url));
        if (existsSync(local)) return { command: exec, args: [local, 'mcp'] };
    } catch {
        // not running from the source tree
    }
    return { command: 'akoso', args: ['mcp'] };
}

/** Write a per-run MCP config file with owner-only permissions where the OS supports them. */
export function writeMcpConfigFile(path: string, config: unknown): void {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    try {
        chmodSync(path, 0o600);
    } catch {
        /* Windows: ACLs, not modes */
    }
}
