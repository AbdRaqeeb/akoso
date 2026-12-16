import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Database, openDb } from '@akoso/db';
import {
    AGENTS_DIR,
    defaultProject,
    formatAgentFile,
    initProject,
    listProjects,
    loadProject,
    parseAgentText,
    readAgentFiles,
    updateAgentFileSpec,
    updateAgents,
} from '../src';
import { makeRepo, sandbox } from './helpers';

let box: ReturnType<typeof sandbox>;
let db: Database;
beforeEach(() => {
    box = sandbox();
    db = openDb();
});
afterEach(() => {
    db.close(true);
    box.cleanup();
});

describe('agent files', () => {
    test('parses frontmatter with inline and block skills and keeps the body', () => {
        const inline = parseAgentText(
            [
                '---',
                'role: builder',
                'runner: mock',
                'model: "fast-model"',
                'skills: [typescript, "code review"]',
                'manager: lead',
                'timeout_min: 12',
                '---',
                '',
                'Always write tests first.',
                '',
            ].join('\n'),
            'builder'
        );
        expect(inline).toMatchObject({
            name: 'builder',
            role: 'builder',
            runner: 'mock',
            model: 'fast-model',
            skills: ['typescript', 'code review'],
            manager: 'lead',
            timeout_min: 12,
            instructions: 'Always write tests first.',
        });

        const block = parseAgentText(
            [
                '---',
                'role: verifier',
                'runner: claude',
                "model: ''",
                'skills:',
                '  - security',
                '  # a comment',
                '  - tests',
                '---',
                'Check the risks.',
            ].join('\n'),
            'reviewer'
        );
        expect(block.skills).toEqual(['security', 'tests']);
        expect(block.model).toBe('');
        expect(block.manager).toBeNull();
        expect(block.timeout_min).toBe(45);
        expect(block.instructions).toBe('Check the risks.');
    });

    test('reports missing or malformed frontmatter clearly', () => {
        expect(() => parseAgentText('no frontmatter', 'builder')).toThrow(/missing frontmatter/);
        expect(() => parseAgentText('---\nrole: builder\nrunner: mock\n', 'builder')).toThrow(/not closed/);
        expect(() => parseAgentText('---\nrole: builder\n---\nbody', 'builder')).toThrow(/needs a runner/);
        expect(() => parseAgentText('---\nrole: builder\nrunner: mock\nbogus: 1\n---\n', 'builder')).toThrow(
            /unknown frontmatter key "bogus"/
        );
        expect(() => parseAgentText('---\nrole: builder\nrunner: mock\ntimeout_min: nope\n---\n', 'builder')).toThrow(
            /timeout_min must be a positive/
        );
        expect(() => parseAgentText('---\nrole: builder\nrunner: mock\n---\n', 'bad name')).toThrow(
            /invalid agent name/
        );
    });

    test('parses heartbeat minutes and wake_on triggers (inline and block) with clear errors', () => {
        const inline = parseAgentText(
            [
                '---',
                'role: builder',
                'runner: mock',
                'heartbeat: 30',
                'wake_on: [assigned, commented, approved]',
                '---',
                'Watch things.',
            ].join('\n'),
            'scout'
        );
        expect(inline.heartbeat_min).toBe(30);
        expect(inline.wake_triggers).toEqual(['assigned', 'commented', 'approved']);

        const block = parseAgentText(
            [
                '---',
                'role: verifier',
                'runner: mock',
                'heartbeat: 0',
                'wake_on:',
                '  - commented',
                '  - approved',
                '---',
                '',
            ].join('\n'),
            'reviewer'
        );
        expect(block.heartbeat_min).toBe(0);
        expect(block.wake_triggers).toEqual(['commented', 'approved']);
        expect(parseAgentText('---\nrole: builder\nrunner: mock\nheartbeat: off\n---\n', 'x').heartbeat_min).toBe(0);

        expect(() => parseAgentText('---\nrole: builder\nrunner: mock\nheartbeat: -2\n---\n', 'x')).toThrow(
            /heartbeat must be 0/
        );
        expect(() => parseAgentText('---\nrole: builder\nrunner: mock\nheartbeat: often\n---\n', 'x')).toThrow(
            /heartbeat must be 0/
        );
        expect(() =>
            parseAgentText('---\nrole: builder\nrunner: mock\nwake_on: [assigned, bogus]\n---\n', 'x')
        ).toThrow(/wake_on entries must be one of/);
    });

    test('formatAgentFile round-trips heartbeat and wake_on when set', () => {
        const text = formatAgentFile({
            role: 'builder',
            runner: 'mock',
            model: '',
            skills: [],
            manager: null,
            timeout_min: 10,
            heartbeat_min: 30,
            wake_triggers: ['assigned', 'approved'],
            instructions: 'Watch.',
        });
        expect(text).toContain('heartbeat: 30');
        expect(text).toContain('wake_on: [assigned, approved]');
        expect(parseAgentText(text, 'scout')).toMatchObject({
            heartbeat_min: 30,
            wake_triggers: ['assigned', 'approved'],
            instructions: 'Watch.',
        });
    });

    test('parses mcp block, block/list args, inline JSON and env secret references', () => {
        const block = parseAgentText(
            [
                '---',
                'role: builder',
                'runner: mock',
                'mcp:',
                '  github:',
                '    command: npx',
                '    args: ["-y", "@modelcontextprotocol/server-github"]',
                '    env:',
                `      GITHUB_TOKEN: \${secret:GITHUB_TOKEN}`,
                '  docs:',
                '    command: docs-mcp',
                '    args:',
                '      - --port',
                '      - "8080"',
                '---',
                'Use the tools.',
            ].join('\n'),
            'builder'
        );
        expect(block.mcp).toEqual({
            github: {
                command: 'npx',
                args: ['-y', '@modelcontextprotocol/server-github'],
                env: { GITHUB_TOKEN: `\${secret:GITHUB_TOKEN}` },
            },
            docs: { command: 'docs-mcp', args: ['--port', '8080'] },
        });
        expect(block.instructions).toBe('Use the tools.');

        const inline = parseAgentText(
            [
                '---',
                'role: builder',
                'runner: mock',
                `mcp: {"search": {"command": "search-mcp", "args": ["--json"], "env": {"KEY": "\${secret:SEARCH_KEY}"}}}`,
                '---',
            ].join('\n'),
            'inline'
        );
        expect(inline.mcp).toEqual({
            search: { command: 'search-mcp', args: ['--json'], env: { KEY: `\${secret:SEARCH_KEY}` } },
        });
        expect(parseAgentText('---\nrole: builder\nrunner: mock\nmcp: {}\n---\n', 'empty').mcp).toEqual({});
    });

    test('rejects malformed mcp mappings with clear errors', () => {
        const base = (mcp: string[]): string => ['---', 'role: builder', 'runner: mock', ...mcp, '---', ''].join('\n');
        expect(() => parseAgentText(base(['mcp:', '  github:', '    args: ["-y"]']), 'x')).toThrow(
            /needs a non-empty command/
        );
        expect(() => parseAgentText(base(['mcp:', '  bad name:', '    command: npx']), 'x')).toThrow(
            /invalid MCP server name/
        );
        expect(() => parseAgentText(base(['mcp:', '  akoso:', '    command: npx']), 'x')).toThrow(/reserved/);
        expect(() => parseAgentText(base(['mcp:', '  AKOSO:', '    command: npx']), 'x')).toThrow(/reserved/);
        expect(() => parseAgentText(base(['mcp:', '  github:', '    command: npx', '    args: [1, 2]']), 'x')).toThrow(
            /args must be a list of strings/
        );
        expect(() =>
            parseAgentText(base(['mcp:', '  github:', '    command: npx', '    env: {"KEY": 42}']), 'x')
        ).toThrow(/env.KEY must be a string/);
        expect(() => parseAgentText(base(['mcp:', '  github:', '    command: npx', '    bogus: 1']), 'x')).toThrow(
            /unknown field "bogus"/
        );
        expect(() => parseAgentText(base(['mcp: nope']), 'x')).toThrow(/inline JSON/);
        expect(() => parseAgentText(base(['mcp: {not json}']), 'x')).toThrow(/inline JSON/);
        expect(() => parseAgentText(base(['mcp:']), 'x')).toThrow(/needs a server mapping/);
    });

    test('formatAgentFile round-trips mcp servers and updateAgentFileSpec preserves them', () => {
        const text = formatAgentFile({
            role: 'builder',
            runner: 'mock',
            model: '',
            skills: [],
            manager: null,
            timeout_min: 10,
            mcp: {
                github: {
                    command: 'npx',
                    args: ['-y', '@modelcontextprotocol/server-github', 'with space'],
                    env: { GITHUB_TOKEN: `\${secret:GITHUB_TOKEN}` },
                },
            },
            instructions: 'Watch.',
        });
        expect(text).toContain('mcp:');
        expect(text).toContain(`GITHUB_TOKEN: "\${secret:GITHUB_TOKEN}"`);
        expect(parseAgentText(text, 'builder').mcp).toEqual({
            github: {
                command: 'npx',
                args: ['-y', '@modelcontextprotocol/server-github', 'with space'],
                env: { GITHUB_TOKEN: `\${secret:GITHUB_TOKEN}` },
            },
        });
    });

    test('formatAgentFile round-trips through the parser', () => {
        const text = formatAgentFile({
            role: 'researcher',
            runner: 'claude',
            model: 'sonnet',
            skills: ['docs', 'web search'],
            manager: 'lead',
            timeout_min: 30,
            instructions: 'Cite every source.',
        });
        expect(parseAgentText(text, 'researcher')).toMatchObject({
            role: 'researcher',
            runner: 'claude',
            model: 'sonnet',
            skills: ['docs', 'web search'],
            manager: 'lead',
            timeout_min: 30,
            instructions: 'Cite every source.',
        });
    });
});

describe('init and config fallback', () => {
    test('init writes the default team once, matching the default agents config', () => {
        const repo = makeRepo(box.root, 'fresh');
        initProject(db, repo);
        const files = readAgentFiles(repo);
        expect(files.map((f) => f.name)).toEqual(['builder', 'lead', 'researcher', 'verifier']);
        const defaults = defaultProject().agents;
        for (const file of files) {
            expect(file).toMatchObject({
                role: file.name,
                runner: defaults[file.name]?.runner,
                model: defaults[file.name]?.model,
                timeout_min: defaults[file.name]?.timeout_min,
                skills: [],
                manager: null,
            });
            expect(file.instructions.length).toBeGreaterThan(10);
        }
        // A second init leaves a hand-edited file alone.
        const builderPath = join(repo, AGENTS_DIR, 'builder.md');
        const custom = formatAgentFile({
            role: 'builder',
            runner: 'mock',
            model: 'kept',
            skills: [],
            manager: null,
            timeout_min: 5,
            instructions: 'Keep me.',
        });
        writeFileSync(builderPath, custom);
        initProject(db, repo);
        expect(readFileSync(builderPath, 'utf8')).toBe(custom);
        expect(existsSync(join(repo, AGENTS_DIR, 'verifier.md'))).toBe(true);
    });

    test('init reflects existing config agents and files take precedence over config', () => {
        const repo = makeRepo(box.root, 'configured', {
            '.akoso/config.json': JSON.stringify({
                project: 'configured',
                agents: { builder: { runner: 'mock', model: 'cfg-model', timeout_min: 20 } },
            }),
        });
        initProject(db, repo);
        const builder = readAgentFiles(repo).find((f) => f.name === 'builder');
        expect(builder).toMatchObject({ runner: 'mock', model: 'cfg-model', timeout_min: 20 });

        // Editing the file wins over the config on load.
        writeFileSync(
            join(repo, AGENTS_DIR, 'builder.md'),
            formatAgentFile({
                role: 'builder',
                runner: 'mock',
                model: 'file-model',
                skills: [],
                manager: null,
                timeout_min: 10,
                instructions: 'File wins.',
            })
        );
        expect(loadProject(repo).agents.builder).toEqual({
            runner: 'mock',
            model: 'file-model',
            timeout_min: 10,
        });

        // Programmatic config edits keep the matching file in step.
        updateAgents(repo, { builder: { model: 'next-model' } }, ['claude', 'mock']);
        expect(loadProject(repo).agents.builder?.model).toBe('next-model');
        updateAgentFileSpec(repo, 'builder', { timeout_min: 15 });
        expect(readAgentFiles(repo).find((f) => f.name === 'builder')?.timeout_min).toBe(15);
    });

    test('legacy config agents still load when there are no agent files', () => {
        const repo = makeRepo(box.root, 'legacy', {
            '.akoso/config.json': JSON.stringify({
                project: 'legacy',
                base_branch: 'main',
                agents: { builder: { runner: 'mock', model: 'legacy-model', timeout_min: 30 } },
            }),
        });
        expect(loadProject(repo).agents.builder).toEqual({
            runner: 'mock',
            model: 'legacy-model',
            timeout_min: 30,
        });
        // Registered without init: no agent files exist yet.
        mkdirSync(join(repo, '.akoso'), { recursive: true });
        expect(listProjects(db)).toEqual([]);
    });
});
