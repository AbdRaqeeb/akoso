/**
 * MCP stdio server (T17): exposes the four agent tools over the Model Context
 * Protocol so any runner that supports MCP servers can call them. The same
 * core service backs `akoso agent …`; context comes from AKOSO_PROJECT,
 * AKOSO_TASK and AKOSO_RUN_ID in the process environment.
 */

import { type AgentToolEnv, newAgentTools } from '@akoso/core';
import { type Database, openDb } from '@akoso/db';
import { appError, logger } from '@akoso/shared';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js';

const TOOL_NAMES = ['issue_new', 'comment', 'block', 'ask'] as const;
type ToolName = (typeof TOOL_NAMES)[number];

const TOOLS: Tool[] = [
    {
        name: 'issue_new',
        description:
            'File a follow-up issue in this project as the agent. Use --blocks-like blockers via `blocks` to mark the new issue blocked by existing issue keys.',
        inputSchema: {
            type: 'object',
            properties: {
                title: { type: 'string', description: 'Issue title' },
                body: { type: 'string', description: 'Issue description' },
                blocks: {
                    type: 'array',
                    items: { type: 'string' },
                    description: 'Issue keys the new issue is blocked by',
                },
                labels: { type: 'array', items: { type: 'string' }, description: 'Labels for the new issue' },
            },
            required: ['title'],
        },
    },
    {
        name: 'comment',
        description: "Post a comment on this task's thread as the agent.",
        inputSchema: {
            type: 'object',
            properties: {
                text: { type: 'string', description: 'Comment text' },
            },
            required: ['text'],
        },
    },
    {
        name: 'block',
        description: 'Mark this task as blocked by another issue (by key).',
        inputSchema: {
            type: 'object',
            properties: {
                key: { type: 'string', description: 'Issue key that blocks this task' },
            },
            required: ['key'],
        },
    },
    {
        name: 'ask',
        description:
            'Ask a person a blocking question on this task; posts the question and pauses the run until someone replies.',
        inputSchema: {
            type: 'object',
            properties: {
                question: { type: 'string', description: 'The question for a person' },
            },
            required: ['question'],
        },
    },
];

export interface McpServerOptions {
    DB: Database;
    env?: AgentToolEnv;
}

function isToolName(name: string): name is ToolName {
    return (TOOL_NAMES as readonly string[]).includes(name);
}

function argsObject(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function textArg(args: Record<string, unknown>, name: string): string {
    const value = args[name];
    if (typeof value !== 'string') throw appError('agent/invalid', `${name} must be a string`);
    return value;
}

function optionalStringArg(args: Record<string, unknown>, name: string): string | undefined {
    const value = args[name];
    if (value === undefined) return undefined;
    if (typeof value !== 'string') throw appError('agent/invalid', `${name} must be a string`);
    return value;
}

function stringListArg(args: Record<string, unknown>, name: string): string[] | undefined {
    const value = args[name];
    if (value === undefined) return undefined;
    if (typeof value === 'string') return [value];
    if (Array.isArray(value) && value.every((item) => typeof item === 'string')) return value as string[];
    throw appError('agent/invalid', `${name} must be a string or an array of strings`);
}

function textResult(value: unknown) {
    return { content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] };
}

function errorResult(error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return { content: [{ type: 'text' as const, text: message }], isError: true };
}

/** Build the MCP server exposing issue_new, comment, block and ask. */
export function createMcpServer(opts: McpServerOptions): Server {
    const server = new Server(
        { name: 'akoso', version: '1.0.0' },
        {
            capabilities: { tools: {} },
            instructions:
                'Akoso agent tools for the current run: file follow-up issues, comment, block, or ask a person.',
        }
    );

    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

    server.setRequestHandler(CallToolRequestSchema, async (request) => {
        const name = request.params.name;
        if (!isToolName(name)) return errorResult(`unknown tool: ${name}`);
        try {
            const args = argsObject(request.params.arguments);
            const tools = newAgentTools({ DB: opts.DB, env: opts.env });
            switch (name) {
                case 'issue_new': {
                    const created = tools.newIssue({
                        title: textArg(args, 'title'),
                        body: optionalStringArg(args, 'body'),
                        blocks: stringListArg(args, 'blocks'),
                        labels: stringListArg(args, 'labels'),
                    });
                    return textResult(created);
                }
                case 'comment':
                    return textResult(tools.comment(textArg(args, 'text')));
                case 'block':
                    return textResult(tools.block(textArg(args, 'key')));
                case 'ask':
                    return textResult(tools.ask(textArg(args, 'question')));
            }
        } catch (error) {
            return errorResult(error);
        }
    });

    return server;
}

export interface RunMcpStdioOptions {
    /** Database handle; defaults to the user's Akoso database (or AKOSO_DB). */
    DB?: Database;
    env?: AgentToolEnv;
}

/** Serve the tools over stdio until the client closes the connection. */
export async function runMcpStdio(opts: RunMcpStdioOptions = {}): Promise<void> {
    const owned = !opts.DB;
    const db = opts.DB ?? openDb();
    const server = createMcpServer({ DB: db, env: opts.env ?? process.env });
    const transport = new StdioServerTransport();
    let close!: () => void;
    const closed = new Promise<void>((resolve) => {
        close = resolve;
    });
    let finished = false;
    const finish = () => {
        if (finished) return;
        finished = true;
        if (owned) {
            try {
                db.close(true);
            } catch {
                // already closed
            }
        }
        close();
    };
    server.onclose = finish;
    process.stdin.once('end', () => {
        void server.close().finally(finish);
    });
    process.stdin.once('close', () => {
        void server.close().finally(finish);
    });
    try {
        await server.connect(transport);
    } catch (error) {
        logger.error({ err: error }, 'mcp server failed to start');
        finish();
    }
    await closed;
}
