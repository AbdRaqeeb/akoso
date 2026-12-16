import { join } from 'node:path';
import { dataDir } from '@akoso/shared';
import type { AgentSpec, ProjectConfig, Settings } from './types';

const agent = (over: Partial<AgentSpec> = {}): AgentSpec => ({ runner: 'claude', model: '', timeout_min: 45, ...over });

export const CONFIG_DIR = '.akoso';
export const CONFIG_FILE = '.akoso/config.json';
export const LEGACY_CONFIG_FILE = '.agent/config.json';

/** Default freshness limit for stored runner sessions (24 hours). */
export const DEFAULT_SESSION_MAX_AGE_MIN = 1440;

export function defaultProject(): ProjectConfig {
    return {
        project: '',
        base_branch: 'main',
        worktree_root: '',
        tasks: { source: 'markdown', file: 'docs/PLAN.md', id_regex: '[A-Z]+-?\\d+(?:\\.\\d+)*', done_marker: '[x]' },
        commands: {
            setup: [],
            checks: [],
            e2e: '',
            e2e_on: [],
            pre_merge: [],
            setup_timeout_min: 25,
            check_timeout_min: 25,
        },
        isolation: { env_script: '.akoso/env.sh', copy_env: [], parallel_safe: true },
        agents: {
            builder: agent({ timeout_min: 60 }),
            verifier: agent({ runner: 'opencode', timeout_min: 40 }),
            researcher: agent({ timeout_min: 40 }),
            lead: agent({ timeout_min: 30 }),
        },
        limits: {
            fix_rounds: 2,
            run_budget_usd: 20,
            auto_merge: false,
            max_tasks: 10,
            async: false,
            autopilot: false,
            builders: 1,
            verifiers: 2,
            requeue_attempts: 2,
            session_max_age_min: DEFAULT_SESSION_MAX_AGE_MIN,
        },
        fallbacks: [],
        research: {
            auto: true,
            required: false,
            triggers: ['\\bai\\b', '\\bresearch\\b', '\\bvendor\\b'],
            dir: 'docs/research',
            timeout_min: 30,
        },
        paths: { allow: [], deny: [] },
        tick: { suffix: '' },
        push: { enabled: false, remote: 'origin', branch: '', no_verify: true },
        preview: { command: '', url: '', port: 0, cwd: '.', env_script: true },
        policy: {},
        plugins: [],
    };
}

export function defaultSettings(): Settings {
    return {
        version: 1,
        ui: { host: '127.0.0.1', port: 4500 },
        server: { base_url: 'http://127.0.0.1:4500', trusted_origins: [] },
        auth: { local_bypass: true },
        defaults: { worktree_root: join(dataDir(), 'worktrees'), fix_rounds: 2, auto_merge: false },
        retention: { runs_days: 30, keep_last_per_task: 3 },
        telemetry: { otlp_endpoint: '' },
        plugins: [],
    };
}
