import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newIssueServiceFromDb, newRunRepository } from '@akoso/core';
import { type Database, openDb } from '@akoso/db';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

let root: string;
let db: Database;
let runId: number;
const main = join(import.meta.dir, '..', '..', 'cli', 'src', 'main.ts');

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-mcp-stdio-'));
    db = openDb(join(root, 'a.db'));
    const now = new Date().toISOString();
    db.run('INSERT INTO projects (name, path, created_at, updated_at) VALUES (?, ?, ?, ?)', ['demo', root, now, now]);
    newIssueServiceFromDb({ DB: db }).create({ project: 'demo', key: 'T-1', title: 'Current task' });
    runId = newRunRepository({ DB: db }).create({
        project: 'demo',
        task: 'T-1',
        state: 'building',
        step: 'builder',
        artifactDir: join(root, 'run'),
    }).id;
});

afterEach(() => {
    db.close(true);
    rmSync(root, { recursive: true, force: true });
});

test('akoso mcp speaks MCP over stdio', async () => {
    const transport = new StdioClientTransport({
        command: 'bun',
        args: [main, 'mcp'],
        cwd: root,
        env: {
            ...(process.env as Record<string, string>),
            XDG_CONFIG_HOME: join(root, 'config'),
            XDG_DATA_HOME: join(root, 'data'),
            XDG_STATE_HOME: join(root, 'state'),
            LOCALAPPDATA: join(root, 'local'),
            AKOSO_DB: join(root, 'a.db'),
            AKOSO_PROJECT: 'demo',
            AKOSO_TASK: 'T-1',
            AKOSO_RUN_ID: String(runId),
            AKOSO_AGENT: 'builder',
        },
        stderr: 'pipe',
    });
    const client = new Client({ name: 'akoso-stdio-test', version: '0.1.0' });
    try {
        await client.connect(transport);
        const listed = await client.listTools();
        expect(listed.tools.map((t) => t.name)).toEqual(['issue_new', 'comment', 'block', 'ask']);
        const result = (await client.callTool({
            name: 'comment',
            arguments: { text: 'Hello over stdio.' },
        })) as { isError?: boolean; content: Array<{ text?: string }> };
        expect(result.isError).toBeFalsy();
        const comments = newIssueServiceFromDb({ DB: db }).comments('demo', 'T-1');
        expect(comments.at(-1)?.body).toBe('Hello over stdio.');
        expect(comments.at(-1)?.authorKind).toBe('agent');
    } finally {
        await client.close();
    }
});
