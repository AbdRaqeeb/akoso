import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newIssueServiceFromDb, newRunRepository } from '@akoso/core';
import { type Database, openDb } from '@akoso/db';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../src';

let root: string;
let db: Database;
let runId: number;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-mcp-'));
    db = openDb(join(root, 'a.db'));
    const now = new Date().toISOString();
    db.run('INSERT INTO projects (name, path, created_at, updated_at) VALUES (?, ?, ?, ?)', ['demo', root, now, now]);
    const issues = newIssueServiceFromDb({ DB: db });
    issues.create({ project: 'demo', key: 'T-1', title: 'Current task' });
    issues.create({ project: 'demo', key: 'T-2', title: 'Other task' });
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

function env(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
    return {
        AKOSO_PROJECT: 'demo',
        AKOSO_TASK: 'T-1',
        AKOSO_RUN_ID: String(runId),
        AKOSO_AGENT: 'builder',
        ...overrides,
    };
}

async function connect(toolEnv: Record<string, string | undefined>) {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createMcpServer({ DB: db, env: toolEnv });
    const client = new Client({ name: 'akoso-test', version: '0.1.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    return {
        client,
        server,
        close: async () => {
            await client.close();
            await server.close();
        },
    };
}

type CallResult = { content: Array<{ type: string; text?: string }>; isError?: boolean };
const callText = (result: unknown) => {
    const r = result as CallResult;
    return r.content[0]?.text ?? '';
};
const callJson = (result: unknown) => JSON.parse(callText(result)) as Record<string, unknown>;

describe('akoso MCP server', () => {
    test('lists the four agent tools and calls each against the run', async () => {
        const { client, close } = await connect(env());
        try {
            const listed = await client.listTools();
            expect(listed.tools.map((t) => t.name)).toEqual(['issue_new', 'comment', 'block', 'ask']);

            const issueResult = await client.callTool({
                name: 'issue_new',
                arguments: {
                    title: 'Add integration test',
                    body: 'Cover the MCP path.',
                    blocks: ['T-1'],
                    labels: ['test'],
                },
            });
            expect((issueResult as CallResult).isError).toBeFalsy();
            expect(callJson(issueResult)).toMatchObject({
                key: 'T-3',
                title: 'Add integration test',
                body: 'Cover the MCP path.',
                status: 'todo',
                source: 'agent',
                createdBy: 'builder',
                labels: ['test'],
                blockedBy: ['T-1'],
            });

            const commentResult = await client.callTool({
                name: 'comment',
                arguments: { text: 'Checked the schema.' },
            });
            expect((commentResult as CallResult).isError).toBeFalsy();
            expect(callJson(commentResult)).toMatchObject({
                author: 'builder',
                authorKind: 'agent',
                body: 'Checked the schema.',
                runId,
            });

            const blockResult = await client.callTool({ name: 'block', arguments: { key: 'T-2' } });
            expect((blockResult as CallResult).isError).toBeFalsy();
            expect(callJson(blockResult)).toMatchObject({ key: 'T-1', blockedBy: ['T-2'] });

            const askResult = await client.callTool({
                name: 'ask',
                arguments: { question: 'Should this be opt-in?' },
            });
            expect((askResult as CallResult).isError).toBeFalsy();
            const asked = callJson(askResult) as {
                comment: { authorKind: string; body: string };
                run: { id: number; state: string; data: { question: string } };
            };
            expect(asked.comment).toMatchObject({ authorKind: 'agent', body: 'Should this be opt-in?' });
            expect(asked.run).toMatchObject({
                id: runId,
                state: 'waiting',
                data: { question: 'Should this be opt-in?' },
            });

            const issues = newIssueServiceFromDb({ DB: db });
            expect(issues.require('demo', 'T-3').createdBy).toBe('builder');
            expect(issues.require('demo', 'T-1').blockedBy).toEqual(['T-2']);
            expect(issues.require('demo', 'T-1').status).toBe('in_review');
            expect(issues.comments('demo', 'T-1').map((c) => c.body)).toEqual([
                'Checked the schema.',
                'Should this be opt-in?',
            ]);
            expect(newRunRepository({ DB: db }).get(runId)?.state).toBe('waiting');
        } finally {
            await close();
        }
    });

    test('tool errors come back as plain isError results', async () => {
        const { client, close } = await connect({});
        try {
            const noContext = await client.callTool({ name: 'comment', arguments: { text: 'hi' } });
            expect((noContext as CallResult).isError).toBe(true);
            expect(callText(noContext)).toContain('not inside an Akoso run');

            const badArgs = await client.callTool({ name: 'issue_new', arguments: {} });
            expect((badArgs as CallResult).isError).toBe(true);
            expect(callText(badArgs)).toContain('title must be a string');

            const unknown = await client.callTool({ name: 'nope', arguments: {} });
            expect((unknown as CallResult).isError).toBe(true);
            expect(callText(unknown)).toContain('unknown tool');
        } finally {
            await close();
        }
    });
});
