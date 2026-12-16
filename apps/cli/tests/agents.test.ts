import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newRunRepository } from '@akoso/core';
import { openDb } from '@akoso/db';
import { killTree, pidAlive } from '@akoso/shared';

let root: string;
let env: Record<string, string>;
const main = join(import.meta.dir, '..', 'src', 'main.ts');

beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-agents-cli-'));
    env = {
        ...(process.env as Record<string, string>),
        XDG_CONFIG_HOME: join(root, 'config'),
        XDG_DATA_HOME: join(root, 'data'),
        XDG_STATE_HOME: join(root, 'state'),
        LOCALAPPDATA: join(root, 'local'),
        AKOSO_DB: join(root, 'cli.db'),
    };
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function cli(...args: string[]) {
    const proc = Bun.spawnSync(['bun', main, ...args], { env, cwd: root });
    return { code: proc.exitCode, out: proc.stdout.toString(), err: proc.stderr.toString() };
}

function cliIn(cwd: string, ...args: string[]) {
    const proc = Bun.spawnSync(['bun', main, ...args], { env, cwd });
    return { code: proc.exitCode, out: proc.stdout.toString(), err: proc.stderr.toString() };
}

function git(cwd: string, ...args: string[]) {
    Bun.spawnSync(['git', '-C', cwd, ...args]);
}

test('agents lists and shows the default team from init, plus custom files', () => {
    const repo = join(root, 'team');
    mkdirSync(join(repo, 'docs'), { recursive: true });
    git(root, 'init', '-q', '-b', 'main', repo);
    git(repo, 'config', 'user.email', 't@e.com');
    git(repo, 'config', 'user.name', 't');
    writeFileSync(join(repo, 'docs', 'PLAN.md'), '- [ ] **T1.1 First** — go\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');

    const init = cli('init', repo);
    expect(init.code).toBe(0);
    expect(init.out).toContain('.akoso/agents/builder.md');
    expect(existsSync(join(repo, '.akoso', 'agents', 'builder.md'))).toBe(true);
    expect(existsSync(join(repo, '.akoso', 'agents', 'verifier.md'))).toBe(true);
    expect(existsSync(join(repo, '.akoso', 'agents', 'researcher.md'))).toBe(true);

    const list = cliIn(repo, 'agents');
    expect(list.code).toBe(0);
    expect(list.out).toContain('builder');
    expect(list.out).toContain('verifier');
    expect(list.out).toContain('researcher');
    expect(list.out).toContain('claude');
    expect(list.out).toContain('opencode');
    expect(list.out).toContain('active');
    expect(list.out).toContain('.akoso/agents/builder.md');

    const shown = cli('agents', 'show', 'builder', '-p', 'team');
    expect(shown.code).toBe(0);
    expect(shown.out).toContain('role');
    expect(shown.out).toContain('timeout_min');
    expect(shown.out).toContain('60');
    expect(shown.out).toContain('Instructions:');
    expect(shown.out).toContain('AGENTS.md');

    mkdirSync(join(repo, '.akoso', 'agents'), { recursive: true });
    writeFileSync(
        join(repo, '.akoso', 'agents', 'reviewer.md'),
        [
            '---',
            'role: verifier',
            'runner: mock',
            'model: review-model',
            'skills: [security, api]',
            'manager: builder',
            'timeout_min: 25',
            'mcp:',
            '  github:',
            '    command: npx',
            '    args: ["-y", "server-github"]',
            '    env:',
            `      GITHUB_TOKEN: \${secret:GITHUB_TOKEN}`,
            '---',
            '',
            'Review carefully for security bugs.',
            '',
        ].join('\n')
    );
    const withCustom = cli('agents', '-p', 'team');
    expect(withCustom.code).toBe(0);
    expect(withCustom.out).toContain('reviewer');
    expect(withCustom.out).toContain('mock:review-model');
    expect(withCustom.out).toContain('manager builder');
    expect(withCustom.out).toContain('skills security, api');
    expect(withCustom.out).toContain('mcp github');

    const custom = cli('agents', 'show', 'reviewer', '-p', 'team', '--json');
    expect(custom.code).toBe(0);
    const parsed = JSON.parse(custom.out) as {
        name: string;
        timeoutMin: number;
        instructions: string;
        skills: string[];
        mcp: Record<string, { command: string; args?: string[]; env?: Record<string, string> }>;
    };
    expect(parsed).toMatchObject({
        name: 'reviewer',
        role: 'verifier',
        runner: 'mock',
        model: 'review-model',
        skills: ['security', 'api'],
        manager: 'builder',
        timeoutMin: 25,
        mcp: {
            github: {
                command: 'npx',
                args: ['-y', 'server-github'],
                env: { GITHUB_TOKEN: `\${secret:GITHUB_TOKEN}` },
            },
        },
        instructions: 'Review carefully for security bugs.',
    });
    const shownCustom = cli('agents', 'show', 'reviewer', '-p', 'team');
    expect(shownCustom.code).toBe(0);
    expect(shownCustom.out).toContain('mcp');
    expect(shownCustom.out).toContain('github');

    const missing = cli('agents', 'show', 'ghost', '-p', 'team');
    expect(missing.code).toBe(1);
    expect(missing.err).toContain('no agent ghost');
});

test('agents falls back to legacy config agents and lets files win', () => {
    const repo = join(root, 'legacy');
    mkdirSync(join(repo, '.akoso'), { recursive: true });
    git(root, 'init', '-q', '-b', 'main', repo);
    git(repo, 'config', 'user.email', 't@e.com');
    git(repo, 'config', 'user.name', 't');
    writeFileSync(
        join(repo, '.akoso', 'config.json'),
        JSON.stringify({
            project: 'legacy',
            base_branch: 'main',
            tasks: { source: 'native', file: '' },
            agents: { builder: { runner: 'mock', model: 'legacy-model', timeout_min: 30 } },
        })
    );
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');
    expect(cli('add', repo, '--name', 'legacy').code).toBe(0);

    const fallback = cli('agents', '-p', 'legacy');
    expect(fallback.code).toBe(0);
    expect(fallback.out).toContain('mock:legacy-model');
    expect(fallback.out).toContain('(config.json)');
    expect(fallback.out).toContain('verifier');

    mkdirSync(join(repo, '.akoso', 'agents'), { recursive: true });
    writeFileSync(
        join(repo, '.akoso', 'agents', 'builder.md'),
        '---\nrole: builder\nrunner: mock\nmodel: file-model\nskills: []\ntimeout_min: 15\n---\nFile wins.\n'
    );
    const overridden = cli('agents', 'show', 'builder', '-p', 'legacy');
    expect(overridden.code).toBe(0);
    expect(overridden.out).toContain('file-model');
    expect(overridden.out).toContain('File wins.');
    const list = cli('agents', '-p', 'legacy');
    expect(list.out).not.toContain('legacy-model');
    expect(list.out.match(/^builder\s/gm)).toHaveLength(1);
});

test('agents pause, resume, reassign and terminate controls', async () => {
    const repo = join(root, 'controls');
    mkdirSync(join(repo, 'docs'), { recursive: true });
    git(root, 'init', '-q', '-b', 'main', repo);
    git(repo, 'config', 'user.email', 't@e.com');
    git(repo, 'config', 'user.name', 't');
    writeFileSync(join(repo, 'docs', 'PLAN.md'), '- [ ] **C1.1 First** — go\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');
    expect(cli('init', repo).code).toBe(0);

    expect(cliIn(repo, 'issue', 'new', 'Open task', '--assignee', 'verifier').out).toContain('Created T-1');
    expect(cliIn(repo, 'issue', 'new', 'Done task', '--assignee', 'verifier', '--status', 'done').out).toContain(
        'Created T-2'
    );

    const paused = cliIn(repo, 'agents', 'pause', 'verifier', '--json');
    expect(paused.code).toBe(0);
    expect(JSON.parse(paused.out)).toMatchObject({ name: 'verifier', paused: true });
    expect(cliIn(repo, 'agents', 'show', 'verifier').out).toContain('paused       yes');
    expect(cliIn(repo, 'agents').out).toContain('paused');
    const resumed = cliIn(repo, 'agents', 'resume', 'verifier');
    expect(resumed.code).toBe(0);
    expect(resumed.out).toContain('Resumed verifier in controls');
    expect(cliIn(repo, 'agents', 'show', 'verifier').out).toContain('paused       no');
    expect(cliIn(repo, 'agents', 'pause', 'ghost').code).toBe(1);
    expect(cliIn(repo, 'agents', 'pause', 'ghost').err).toContain('no agent ghost in controls');

    const reassign = cliIn(repo, 'agents', 'reassign', 'verifier', 'builder', '--json');
    expect(reassign.code).toBe(0);
    expect(JSON.parse(reassign.out)).toMatchObject({
        from: 'verifier',
        to: 'builder',
        count: 1,
        keys: ['T-1'],
    });
    const open = JSON.parse(cliIn(repo, 'issue', 'show', 'T-1', '--json').out) as { assignee: string };
    expect(open.assignee).toBe('builder');
    const done = JSON.parse(cliIn(repo, 'issue', 'show', 'T-2', '--json').out) as { assignee: string };
    expect(done.assignee).toBe('verifier');
    expect(cliIn(repo, 'agents', 'reassign', 'verifier', 'ghost').code).toBe(1);
    expect(cliIn(repo, 'agents', 'reassign', 'verifier', 'ghost').err).toContain('no agent ghost in controls');
    expect(cliIn(repo, 'agents', 'reassign', 'verifier', 'verifier').code).toBe(1);

    expect(cliIn(repo, 'issue', 'new', 'Live task', '--assignee', 'builder').out).toContain('Created T-3');
    const child = Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 1000)'], {
        stdout: 'ignore',
        stderr: 'ignore',
    });
    try {
        const deadline = Date.now() + 2000;
        while (!pidAlive(child.pid) && Date.now() < deadline) await Bun.sleep(10);
        expect(pidAlive(child.pid)).toBe(true);
        const db = openDb(join(root, 'cli.db'));
        let runId = 0;
        try {
            const run = newRunRepository({ DB: db }).create({
                project: 'controls',
                task: 'T-3',
                state: 'building',
                step: 'builder round 1',
                data: { pid: child.pid },
            });
            runId = run.id;
        } finally {
            db.close(true);
        }
        const terminated = cliIn(repo, 'agents', 'terminate', 'builder', '--json');
        expect(terminated.code).toBe(0);
        const result = JSON.parse(terminated.out) as {
            agent: { name: string; paused: boolean };
            stoppedRuns: number;
            runIds: number[];
            pids: number[];
        };
        expect(result).toMatchObject({
            agent: { name: 'builder', paused: true },
            stoppedRuns: 1,
            runIds: [runId],
            pids: [child.pid],
        });
        expect(cliIn(repo, 'agents', 'show', 'builder').out).toContain('paused       yes');
        const until = Date.now() + 3000;
        while (pidAlive(child.pid) && Date.now() < until) await Bun.sleep(20);
        expect(pidAlive(child.pid)).toBe(false);
        const db2 = openDb(join(root, 'cli.db'));
        try {
            const run = newRunRepository({ DB: db2 }).get(runId);
            expect(run).toMatchObject({ state: 'stopped', step: 'agent terminated' });
            expect(run?.finishedAt).not.toBeNull();
        } finally {
            db2.close(true);
        }
        const again = cliIn(repo, 'agents', 'terminate', 'builder');
        expect(again.code).toBe(0);
        expect(again.out).toContain('stopped 0 runs; agent paused');
        const missing = cliIn(repo, 'agents', 'terminate', 'ghost');
        expect(missing.code).toBe(1);
        expect(missing.err).toContain('no agent ghost in controls');
    } finally {
        if (pidAlive(child.pid)) killTree(child.pid, true);
    }
});
