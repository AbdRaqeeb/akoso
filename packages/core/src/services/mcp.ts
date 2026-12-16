/**
 * Per-agent MCP servers (T38): validate the stored mapping and resolve
 * `${secret:NAME}` references in command, args and env values against a
 * project's decrypted secrets right before spawning a run. Resolved values are
 * only handed to adapters; never log or store the returned map.
 */

import type { McpConfig, McpServerConfig } from '@akoso/adapter-sdk';
import { appError } from '@akoso/shared';

const SECRET_REF = /\$\{secret:([^}]*)\}/g;
const MCP_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface McpResolveContext {
    project?: string;
    agent?: string;
}

function resolveString(
    value: string,
    secrets: Record<string, string>,
    server: string,
    context: McpResolveContext
): string {
    return value.replace(SECRET_REF, (_match, rawName: string) => {
        const name = rawName.trim();
        if (!name) throw appError('mcp/invalid', `MCP server "${server}" has an empty secret reference`);
        if (!Object.hasOwn(secrets, name)) {
            const agent = context.agent ? ` for agent "${context.agent}"` : '';
            const project = context.project ? ` in ${context.project}` : '';
            throw appError(
                'secret/not-found',
                `MCP server "${server}"${agent}${project} references missing secret "${name}" (set it with \`akoso secret set ${name}\`)`
            );
        }
        return secrets[name] as string;
    });
}

/** Validate and resolve one agent's MCP servers. `akoso` is reserved and always added by adapters. */
export function resolveMcpServers(
    mcp: McpConfig | undefined,
    secrets: Record<string, string>,
    context: McpResolveContext = {}
): McpConfig {
    const out: McpConfig = {};
    for (const [name, raw] of Object.entries(mcp ?? {})) {
        if (!MCP_NAME.test(name)) {
            throw appError('mcp/invalid', `invalid MCP server name "${name}" (use letters, digits, . _ -)`);
        }
        if (name.toLowerCase() === 'akoso') {
            throw appError(
                'mcp/invalid',
                `MCP server name "${name}" is reserved; Akoso's own server is always included`
            );
        }
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
            throw appError('mcp/invalid', `MCP server "${name}" must be an object with command, optional args and env`);
        }
        if (typeof raw.command !== 'string' || !raw.command.trim()) {
            throw appError('mcp/invalid', `MCP server "${name}" needs a non-empty command`);
        }
        const spec: McpServerConfig = { command: resolveString(raw.command, secrets, name, context) };
        if (raw.args !== undefined) {
            if (!Array.isArray(raw.args) || raw.args.some((item) => typeof item !== 'string')) {
                throw appError('mcp/invalid', `MCP server "${name}" args must be a list of strings`);
            }
            spec.args = raw.args.map((item) => resolveString(item, secrets, name, context));
        }
        if (raw.env !== undefined) {
            if (typeof raw.env !== 'object' || raw.env === null || Array.isArray(raw.env)) {
                throw appError('mcp/invalid', `MCP server "${name}" env must be a mapping of names to strings`);
            }
            const env: Record<string, string> = {};
            for (const [key, value] of Object.entries(raw.env)) {
                if (typeof value !== 'string') {
                    throw appError('mcp/invalid', `MCP server "${name}" env.${key} must be a string`);
                }
                env[key] = resolveString(value, secrets, name, context);
            }
            spec.env = env;
        }
        out[name] = spec;
    }
    return out;
}
