import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Database, openDb } from '@akoso/db';
import {
    AGENTS_DIR,
    type ConfigWriteChange,
    initProject,
    saveSettings,
    setConfigKey,
    unifiedDiff,
    updateAgents,
    updateSettings,
    writeDefaultAgentFiles,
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

function collector() {
    const changes: ConfigWriteChange[] = [];
    return {
        changes,
        history: {
            record(change: ConfigWriteChange) {
                changes.push(change);
            },
        },
    };
}

describe('unifiedDiff', () => {
    test('formats a changed line with headers and +/- lines', () => {
        const diff = unifiedDiff('{\n  "a": 1,\n  "b": 2\n}\n', '{\n  "a": 1,\n  "b": 3\n}\n', '.akoso/config.json');
        expect(diff).toContain('--- a/.akoso/config.json');
        expect(diff).toContain('+++ b/.akoso/config.json');
        expect(diff).toContain('-  "b": 2');
        expect(diff).toContain('+  "b": 3');
        expect(diff).toContain('@@ ');
    });

    test('uses /dev/null for new files and returns empty for identical text', () => {
        expect(unifiedDiff(null, 'hello\n', 'x.md')).toContain('--- /dev/null');
        expect(unifiedDiff('a\nb\n', 'a\nb\n', 'x.md')).toBe('');
        expect(unifiedDiff('', '', 'x.md')).toBe('');
    });
});

describe('config writers call the history sink with snapshots and diffs', () => {
    test('setConfigKey records config and matching agent file writes', () => {
        const repo = makeRepo(box.root, 'writes');
        initProject(db, repo, 'writes');
        const { changes, history } = collector();
        setConfigKey(repo, 'limits.fix_rounds', 5, {
            history,
            actor: 'ada',
            project: 'writes',
            action: 'set limits.fix_rounds',
        });
        expect(changes).toHaveLength(1);
        const configChange = changes[0] as ConfigWriteChange;
        expect(configChange).toMatchObject({
            repo,
            project: 'writes',
            target: 'config',
            path: '.akoso/config.json',
            actor: 'ada',
            action: 'set limits.fix_rounds',
        });
        expect(configChange.previous).toContain('"fix_rounds": 2');
        expect(configChange.snapshot).toContain('"fix_rounds": 5');
        expect(configChange.diff).toMatch(/-\s+"fix_rounds": 2/);
        expect(configChange.diff).toMatch(/\+\s+"fix_rounds": 5/);
        expect(JSON.parse(configChange.snapshot).limits.fix_rounds).toBe(5);

        changes.length = 0;
        setConfigKey(repo, 'agents.builder.model', 'model-x', { history, actor: 'ada', project: 'writes' });
        expect(changes.map((change) => change.target)).toEqual(['config', 'agent']);
        const agentChange = changes[1] as ConfigWriteChange;
        expect(agentChange.path).toBe('.akoso/agents/builder.md');
        expect(agentChange.previous).toContain('model:');
        expect(agentChange.snapshot).toContain('model: model-x');
        expect(agentChange.diff).toContain('+model: model-x');
        expect(agentChange.snapshot).toBe(readFileSync(join(repo, AGENTS_DIR, 'builder.md'), 'utf8'));
    });

    test('updateAgents records config and edited agent files', () => {
        const repo = makeRepo(box.root, 'agents');
        initProject(db, repo, 'agents');
        const { changes, history } = collector();
        updateAgents(repo, { builder: { runner: 'mock', model: 'm1' } }, ['mock'], {
            history,
            actor: 'cli',
            project: 'agents',
            action: 'update agents',
        });
        expect(changes.map((change) => change.target).sort()).toEqual(['agent', 'config']);
        const agent = changes.find((change) => change.target === 'agent');
        expect(agent).toMatchObject({ path: '.akoso/agents/builder.md', actor: 'cli', project: 'agents' });
        expect(agent?.snapshot).toContain('runner: mock');
        expect(agent?.diff).toMatch(/\+runner: mock/);
    });

    test('new default agent files record one snapshot each', () => {
        const repo = makeRepo(box.root, 'fresh');
        const { changes, history } = collector();
        const created = writeDefaultAgentFiles(repo, undefined, { history, actor: 'cli', project: 'fresh' });
        expect(created).toHaveLength(4);
        expect(changes).toHaveLength(4);
        for (const change of changes) {
            expect(change.target).toBe('agent');
            expect(change.previous).toBeNull();
            expect(change.path.startsWith('.akoso/agents/')).toBe(true);
            expect(change.diff).toContain('--- /dev/null');
            expect(change.snapshot).toBe(readFileSync(join(repo, change.path), 'utf8'));
        }
    });

    test('settings writes record full settings.json snapshots with diffs', () => {
        const { changes, history } = collector();
        updateSettings({ retention: { runs_days: 7 } }, { history, actor: 'admin', project: null });
        expect(changes).toHaveLength(1);
        expect(changes[0]).toMatchObject({
            target: 'settings',
            path: 'settings.json',
            actor: 'admin',
            project: null,
            previous: null,
        });
        expect(JSON.parse(changes[0]?.snapshot ?? '{}').retention.runs_days).toBe(7);
        expect(changes[0]?.diff).toContain('--- /dev/null');

        const before = changes[0]?.snapshot ?? '';
        saveSettings(JSON.parse(before) as Parameters<typeof saveSettings>[0], { history, actor: 'admin' });
        expect(changes[1]?.previous).toBe(before);
        expect(changes[1]?.diff).toBe('');
        expect(existsSync(join(box.root, 'config', 'akoso', 'settings.json'))).toBe(true);
    });
});
