/**
 * The shape of `.akoso/config.json`. Keys are snake_case and match aroom's
 * `.agent/config.json`, so an aroom config imports almost unchanged.
 */

export interface PluginConfig {
    use: string;
    options?: Record<string, unknown>;
}

/** A plugin entry in settings or project config: a package/path string or `{ use, options }`. */
export type PluginEntry = string | PluginConfig;

export interface AgentSpec {
    runner: string;
    model: string;
    timeout_min: number;
}

export interface FallbackSpec {
    runner: string;
    model: string;
}

export interface ProjectConfig {
    project: string;
    base_branch: string;
    /** Empty means `<data dir>/worktrees/<project>`. */
    worktree_root: string;
    tasks: {
        /** Task source adapter id: markdown, files, github, native. */
        source: string;
        file: string;
        id_regex: string;
        done_marker: string;
        [key: string]: unknown;
    };
    commands: {
        setup: string[];
        checks: string[];
        e2e: string;
        e2e_on: string[];
        pre_merge: string[];
        setup_timeout_min: number;
        check_timeout_min: number;
    };
    isolation: {
        env_script: string;
        copy_env: string[];
        parallel_safe: boolean;
    };
    agents: Record<string, AgentSpec>;
    limits: {
        fix_rounds: number;
        run_budget_usd: number;
        auto_merge: boolean;
        max_tasks: number;
        async: boolean;
        autopilot: boolean;
        builders: number;
        verifiers: number;
        requeue_attempts: number;
        /** Stored runner sessions older than this many minutes start fresh (T30). */
        session_max_age_min: number;
    };
    /** Models to rotate to on quota, rate-limit or model-unavailable errors, in order. */
    fallbacks: FallbackSpec[];
    research: {
        auto: boolean;
        required: boolean;
        triggers: string[];
        dir: string;
        timeout_min: number;
    };
    paths: { allow: string[]; deny: string[] };
    tick: { suffix: string };
    push: { enabled: boolean; remote: string; branch: string; no_verify: boolean };
    preview: { command: string; url: string; port: number; cwd: string; env_script: boolean };
    /** Per-label review stages: label -> ordered named agents; `[]` skips verification. */
    policy: Record<string, string[]>;
    plugins: PluginEntry[];
}

/** A loaded config with the fields resolved for this machine. */
export interface ResolvedProject extends ProjectConfig {
    /** Absolute path of the main checkout. */
    repo: string;
}

/** How long run artifacts are kept and how many attempts per task always survive pruning. */
export interface RetentionSettings {
    runs_days: number;
    keep_last_per_task: number;
}

/** OpenTelemetry export (T39). Empty endpoint disables it. */
export interface TelemetrySettings {
    otlp_endpoint: string;
}

/** Install-wide settings in `<config dir>/settings.json`. */
export interface Settings {
    version: number;
    ui: { host: string; port: number };
    /** Public address the dashboard and auth callbacks use, and extra allowed origins. */
    server: {
        base_url: string;
        trusted_origins: string[];
    };
    auth: {
        /** Treat loopback requests with no session as the instance admin (default true). */
        local_bypass: boolean;
        /** Optional fixed secret; otherwise read from env or a generated config file. */
        secret?: string;
        google?: { client_id?: string; client_secret?: string };
        github?: { client_id?: string; client_secret?: string };
    };
    defaults: { worktree_root: string; fix_rounds: number; auto_merge: boolean };
    /** Automatic and manual pruning of old run artifacts. */
    retention: RetentionSettings;
    telemetry: TelemetrySettings;
    plugins: PluginEntry[];
}
