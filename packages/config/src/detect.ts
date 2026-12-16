/** Guess a repo's task file, commands and preview server for `akoso init`. */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { readJson } from '@akoso/shared';
import type { ProjectConfig } from './types';

const has = (repo: string, ...names: string[]) => names.some((n) => existsSync(join(repo, n)));
const readText = (path: string) => {
    try {
        return readFileSync(path, 'utf8');
    } catch {
        return '';
    }
};

const ID_PATTERNS = ['M\\d+\\.\\d+', 'T-\\d{3,}', '[A-Z]{1,4}-\\d{2,}', '\\d+\\.\\d+'];

/** The task id pattern used by checklist lines in a markdown plan, most specific first. */
export function detectIdRegex(path: string): string | null {
    const text = readText(path);
    if (!text) return null;
    for (const pattern of ID_PATTERNS) {
        if (new RegExp(`^\\s*[-*]\\s*\\[[ xX]\\]\\s+(?:\\*\\*)?(${pattern})`, 'm').test(text)) return pattern;
    }
    return null;
}

export function detectTasks(repo: string): ProjectConfig['tasks'] {
    const candidates = [
        'docs/PLAN.md',
        'docs/TASKS.md',
        'docs/BACKLOG.md',
        'TASKS.md',
        'PLAN.md',
        'TODO.md',
        'docs/TODO.md',
    ];
    for (const rel of candidates) {
        const regex = detectIdRegex(join(repo, rel));
        if (regex) return { source: 'markdown', file: rel, id_regex: regex, done_marker: '[x]' };
    }
    return { source: 'native', file: '', id_regex: '[A-Za-z0-9._-]+', done_marker: '[x]' };
}

function packageManager(repo: string): 'pnpm' | 'yarn' | 'bun' | 'npm' | null {
    if (has(repo, 'pnpm-lock.yaml', 'pnpm-workspace.yaml')) return 'pnpm';
    if (has(repo, 'yarn.lock')) return 'yarn';
    if (has(repo, 'bun.lockb', 'bun.lock')) return 'bun';
    if (has(repo, 'package-lock.json', 'package.json')) return 'npm';
    return null;
}

/** npm has no `npm lint`, and `bun test` starts Bun's own runner instead of the script. */
function runScript(pm: 'pnpm' | 'yarn' | 'bun' | 'npm', name: string): string {
    return pm === 'npm' || pm === 'bun' ? `${pm} run ${name}` : `${pm} ${name}`;
}

export function detectCommands(
    repo: string
): Pick<ProjectConfig['commands'], 'setup' | 'checks' | 'e2e' | 'e2e_on' | 'pre_merge'> {
    const pm = packageManager(repo);
    if (pm) {
        const pkg = readJson<{ scripts?: Record<string, string> }>(join(repo, 'package.json'), {});
        const scripts = pkg.scripts ?? {};
        const script = (name: string) => runScript(pm, name);
        let checks = ['lint', 'typecheck', 'test'].filter((s) => scripts[s]).map(script);
        if (!checks.length && scripts.check) checks = [script('check')];
        const e2e = scripts.e2e ? script('e2e') : '';
        const e2eOn = e2e ? ['apps/web', 'src', 'web'].filter((d) => existsSync(join(repo, d))).slice(0, 1) : [];
        const preMerge = scripts.typecheck ? [script('typecheck')] : [];
        return { setup: [`${pm} install`], checks, e2e, e2e_on: e2eOn, pre_merge: preMerge };
    }
    if (has(repo, 'composer.json')) {
        return {
            setup: ['composer install'],
            checks: has(repo, 'vendor') ? ['composer test'] : [],
            e2e: '',
            e2e_on: [],
            pre_merge: [],
        };
    }
    if (has(repo, 'pyproject.toml'))
        return { setup: ['uv sync'], checks: ['uv run pytest -q'], e2e: '', e2e_on: [], pre_merge: [] };
    if (has(repo, 'go.mod'))
        return {
            setup: ['go mod download'],
            checks: ['go test ./...'],
            e2e: '',
            e2e_on: [],
            pre_merge: ['go vet ./...'],
        };
    if (has(repo, 'Cargo.toml'))
        return { setup: ['cargo fetch'], checks: ['cargo test'], e2e: '', e2e_on: [], pre_merge: ['cargo check'] };
    return { setup: [], checks: [], e2e: '', e2e_on: [], pre_merge: [] };
}

export function detectPreview(repo: string): ProjectConfig['preview'] {
    const none = { command: '', url: '', port: 0, cwd: '.', env_script: true };
    const pm = packageManager(repo);
    if (!pm) return none;
    let port = 0;
    for (const rel of ['apps/web/.env', 'apps/web/.env.local', '.env', '.env.local']) {
        const match = readText(join(repo, rel)).match(/^(?:WEB_PORT|PORT|VITE_PORT)\s*=\s*(\d+)/m);
        if (match) {
            port = Number(match[1]);
            break;
        }
    }
    const vite = ['apps/web/vite.config.ts', 'vite.config.ts'].map((r) => join(repo, r)).find((p) => existsSync(p));
    if (vite && !port) port = Number(readText(vite).match(/port:\s*(\d+)/)?.[1] ?? 0);
    const scripts = readJson<{ scripts?: Record<string, string> }>(join(repo, 'package.json'), {}).scripts ?? {};
    let command = '';
    if (scripts.dev) command = runScript(pm, 'dev');
    else if (existsSync(join(repo, 'apps/web'))) {
        const name = readJson<{ name?: string }>(join(repo, 'apps/web/package.json'), {}).name;
        if (name) command = pm === 'pnpm' ? `pnpm --filter ${name} dev` : `${pm} run --cwd apps/web dev`;
    }
    if (!command) return none;
    if (!port) port = has(repo, 'next.config.ts', 'next.config.js', 'next.config.mjs') ? 3000 : 5173;
    return { command, url: `http://localhost:${port}`, port, cwd: '.', env_script: true };
}

const SKIP_DIRS = new Set(['.git', 'node_modules', '.next', 'dist', 'build', 'vendor', '.akoso', '.agent']);

/** .env files (not .env.example) up to two folders deep: copied into each task's worktree. */
export function findEnvFiles(repo: string, limit = 8): string[] {
    const found: string[] = [];
    const walk = (dir: string, depth: number) => {
        if (depth > 2) return;
        let entries: import('node:fs').Dirent[];
        try {
            entries = readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            if (entry.isDirectory()) {
                if (!SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name), depth + 1);
            } else if (entry.name === '.env' || (entry.name.startsWith('.env.') && entry.name !== '.env.example')) {
                found.push(relative(repo, join(dir, entry.name)).split(sep).join('/'));
            }
        }
    };
    walk(repo, 0);
    return found.sort().slice(0, limit);
}
