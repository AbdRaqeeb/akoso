/**
 * The pipeline's building blocks, ported from Agent Room's pipeline.py:
 * the brief, project commands (setup, checks, e2e, pre-merge), verify.md
 * parsing, the integration gate and research.
 */

import {
    copyFileSync,
    createWriteStream,
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    writeFileSync,
} from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import type { ResolvedProject } from '@akoso/config';
import { abortMerge, changedFiles, git, trialMerge } from '@akoso/git';
import { bashCommand, slug, stream, tail } from '@akoso/shared';
import type { Goal } from '../types/goal';
import type { Issue } from '../types/issue';

export interface CheckResult {
    state: 'pass' | 'fail';
    exit: number;
    durationS: number;
    log: string;
}

/** Run one project command in the worktree's login shell, output to `logPath`. */
export async function execute(
    project: ResolvedProject,
    cwd: string,
    command: string,
    logPath: string,
    timeoutMin: number,
    signal?: AbortSignal,
    mask?: (text: string) => string
): Promise<{ code: number; durationS: number }> {
    mkdirSync(dirname(logPath), { recursive: true });
    const started = Date.now();
    const out = createWriteStream(logPath);
    const cmd = bashCommand(command, { envScript: project.isolation.env_script || undefined, cwd });
    const handle = stream(cmd, {
        cwd,
        env: { CI: '1', NO_COLOR: '1', FORCE_COLOR: '0' },
        timeoutMs: timeoutMin * 60_000,
        onLine: (line) => out.write(`${mask ? mask(line) : line}\n`),
    });
    const onAbort = () => handle.stop();
    signal?.addEventListener('abort', onAbort, { once: true });
    const { code, timedOut } = await handle.exited;
    signal?.removeEventListener('abort', onAbort);
    if (timedOut) out.write('\n[akoso] timeout\n');
    await new Promise<void>((done) => out.end(done));
    return { code: timedOut ? -9 : code, durationS: Math.round((Date.now() - started) / 100) / 10 };
}

export function checkCommands(project: ResolvedProject, includeE2e: boolean): string[] {
    const commands = [...project.commands.checks];
    if (includeE2e && project.commands.e2e) commands.push(project.commands.e2e);
    return commands;
}

/** E2E only when configured and, if `e2e_on` is set, when the diff touches one of those paths. */
export function needsE2e(project: ResolvedProject, worktree: string, base: string): boolean {
    if (!project.commands.e2e) return false;
    const prefixes = project.commands.e2e_on;
    if (!prefixes.length) return true;
    return changedFiles(worktree, base).some((file) => prefixes.some((p) => file.startsWith(p)));
}

/** Commands for the integration gate: configured, or the first typecheck check. */
export function preMergeCommands(project: ResolvedProject): string[] {
    if (project.commands.pre_merge.length) return project.commands.pre_merge;
    return project.commands.checks.filter((c) => /typecheck/i.test(c)).slice(0, 1);
}

/** Copy env files and the env script from the main checkout into a fresh worktree. */
export function copyEnvFiles(project: ResolvedProject, worktree: string): string[] {
    const copied: string[] = [];
    const files = [...project.isolation.copy_env, project.isolation.env_script].filter(Boolean);
    for (const rel of files) {
        const source = join(project.repo, rel);
        const target = join(worktree, rel);
        if (existsSync(source) && !existsSync(target)) {
            mkdirSync(dirname(target), { recursive: true });
            copyFileSync(source, target);
            copied.push(rel);
        }
    }
    return copied;
}

export function failedCheckLogs(checks: Record<string, CheckResult>, lines = 120): string {
    const out: string[] = [];
    for (const [command, info] of Object.entries(checks)) {
        if (info.state === 'fail') out.push(`### \`${command}\` (exit ${info.exit})`, tail(info.log, lines));
    }
    return out.join('\n') || 'Checks failed but no log was captured.';
}

/**
 * Read the verifier's verdict. Missing file or no verdict line means FAIL.
 * For a FAIL, the issues are the blocker/critical/major lines, or the Issues
 * section, or the end of the file.
 */
export function parseVerify(path: string): { verdict: 'PASS' | 'FAIL'; issues: string } {
    let text: string;
    try {
        text = readFileSync(path, 'utf8');
    } catch {
        return { verdict: 'FAIL', issues: 'The verifier did not write verify.md.' };
    }
    const match = /^\s*verdict\s*:\s*\**\s*(PASS|FAIL)\b/im.exec(text);
    const verdict = (match?.[1]?.toUpperCase() as 'PASS' | 'FAIL' | undefined) ?? 'FAIL';
    const issues = text
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => /^[-*]\s*\[(blocker|major|minor|critical)\]/i.test(l));
    const blockers = issues.filter((l) => /\[(blocker|critical|major)\]/i.test(l));
    if (verdict === 'FAIL' && !blockers.length) {
        const section = /##\s*Issues\s*([\s\S]+)$/i.exec(text);
        return { verdict, issues: section?.[1]?.trim() || text.slice(-2500) };
    }
    return { verdict, issues: blockers.length ? blockers.join('\n') : 'See verify.md.' };
}

export interface PolicyStage {
    name: string;
    label: string;
}

export interface PolicySelection {
    /** Labels on the issue that have an entry in `policy` (sorted). */
    matchedLabels: string[];
    /** Ordered, de-duplicated named stages to run. */
    stages: PolicyStage[];
    /** True when a policy label matched but every matched list was empty. */
    skip: boolean;
}

/**
 * Pick review stages for an issue from the project's per-label execution
 * policy. Labels are inspected in sorted order; stages keep their configured
 * order and run once each across labels. No matched label means the default
 * verifier flow.
 */
export function selectPolicyStages(policy: Record<string, string[]>, labels: string[]): PolicySelection {
    const matchedLabels = [...new Set(labels.map((label) => label.trim()).filter(Boolean))]
        .filter((label) => Object.hasOwn(policy, label))
        .sort();
    if (!matchedLabels.length) return { matchedLabels: [], stages: [], skip: false };
    const stages: PolicyStage[] = [];
    const seen = new Set<string>();
    for (const label of matchedLabels) {
        const list = policy[label];
        if (!Array.isArray(list)) continue;
        for (const raw of list) {
            if (typeof raw !== 'string') continue;
            const name = raw.trim();
            if (!name || seen.has(name)) continue;
            seen.add(name);
            stages.push({ name, label });
        }
    }
    return { matchedLabels, stages, skip: stages.length === 0 };
}

/** Artifact inside the run folder for one policy review stage (`verifier` keeps verify.md). */
export function policyStageFile(name: string): string {
    return name === 'verifier' ? 'verify.md' : `verify-${slug(name)}.md`;
}

/**
 * Merge the current base into the worktree without committing, run the
 * pre-merge commands on the result, then undo the merge. Catches a branch
 * that passes on its own but breaks on today's base.
 */
export async function integrationGate(
    project: ResolvedProject,
    worktree: string,
    logDir: string,
    onCheck: (text: string) => void,
    signal?: AbortSignal,
    mask?: (text: string) => string
): Promise<{ ok: boolean; detail: string }> {
    const commands = preMergeCommands(project);
    if (!commands.length) return { ok: true, detail: '' };
    const base = project.base_branch;
    const trial = trialMerge(worktree, base);
    if (trial === 'conflict') {
        return {
            ok: false,
            detail: `The branch conflicts with the current \`${base}\`. Merge \`${base}\` into the branch, resolve the conflicts and keep the checks green.`,
        };
    }
    if (trial === 'up_to_date') return { ok: true, detail: '' };
    const failures: string[] = [];
    try {
        for (const [i, command] of commands.entries()) {
            const log = join(logDir, `${i + 1}-${slug(command)}.log`);
            const { code, durationS } = await execute(
                project,
                worktree,
                command,
                log,
                project.commands.check_timeout_min,
                signal,
                mask
            );
            onCheck(`${command}: exit ${code} (${durationS}s)`);
            if (code !== 0) failures.push(`\`${command}\` failed on the merged tree:\n\n${tail(log, 80)}`);
        }
    } finally {
        abortMerge(worktree);
    }
    return failures.length
        ? { ok: false, detail: `The branch merges cleanly but fails on the current base:\n\n${failures.join('\n\n')}` }
        : { ok: true, detail: '' };
}

/** Commit anything the verifier wrote (tests). Returns whether it committed. */
export function commitVerifierChanges(worktree: string, task: string): boolean {
    if (!git(worktree, 'status', '--porcelain').stdout.trim()) return false;
    git(worktree, 'add', '-A');
    return git(worktree, 'commit', '-m', `test: verifier checks (${task})`).code === 0;
}

/** Does this task look like it needs research first? Skill tags like "(ai)" do not count. */
export function researchNeeded(
    project: ResolvedProject,
    issue: Pick<Issue, 'key' | 'title' | 'body' | 'labels'>
): boolean {
    if (!project.research.auto) return false;
    if (issue.labels.includes('research')) return true;
    const text = `${issue.key} ${issue.title} ${issue.body}`.replace(/\([^()]*\)/g, ' ');
    return project.research.triggers.some((trigger) => {
        try {
            return new RegExp(trigger, 'i').test(text);
        } catch {
            return text.toLowerCase().includes(trigger.toLowerCase());
        }
    });
}

/** An existing research note for this task in the worktree, if any. */
export function existingResearch(project: ResolvedProject, worktree: string, key: string): string | undefined {
    const dir = join(worktree, project.research.dir);
    if (!existsSync(dir)) return undefined;
    const prefix = slug(key);
    const found = readdirSync(dir)
        .filter((f) => f.startsWith(prefix) && f.endsWith('.md'))
        .sort();
    return found[0] ? relative(worktree, join(dir, found[0])).split(sep).join('/') : undefined;
}

export function commitMessage(issue: Pick<Issue, 'key' | 'title'>, kind = 'feat'): string {
    let title = issue.title.trim().replace(/\.$/, '');
    if (title) title = title[0]?.toLowerCase() + title.slice(1);
    if (title.length > 70) title = `${title.slice(0, 69).trimEnd()}…`;
    return `${kind}: ${title} (${issue.key})`;
}

export interface BriefInput {
    project: ResolvedProject;
    issue: Issue;
    worktree: string;
    branch: string;
    baseSha: string;
    artifactDir: string;
    researchPath?: string;
    resumeNote?: string;
    resumed?: boolean;
    /** Goal chain ordered root → linked goal (mission first when it exists). */
    goals?: Goal[];
}

function goalSnippet(body: string): string {
    const text = body.replace(/\s+/g, ' ').trim();
    return text.length > 320 ? `${text.slice(0, 319).trimEnd()}…` : text;
}

function whyLines(issue: Issue, goals: Goal[]): string[] {
    const label = (goal: Goal) => (goal.project === null ? 'Mission' : `Goal (${goal.project})`);
    const chain = goals.map((goal) => `**${goal.title}**`);
    chain.push(`**${issue.key} ${issue.title}**`);
    const lines = ['## Why this matters', '', `Goal chain: ${chain.join(' → ')}`, ''];
    if (!goals.length) {
        lines.push(
            'No mission or goal is linked yet. Set the mission with `akoso goal new "…"` and link this task with `akoso goal link ' +
                `${issue.key} GOAL\`.`
        );
    } else {
        for (const goal of goals) {
            const snippet = goalSnippet(goal.body);
            lines.push(`- ${label(goal)}: **${goal.title}**${snippet ? ` — ${snippet}` : ''}`);
        }
        lines.push(`- This task: **${issue.key} ${issue.title}**`);
    }
    lines.push('');
    return lines;
}

/** The work order the builder reads first. */
export function writeBrief(b: BriefInput): string {
    const { project, issue } = b;
    const path = join(b.artifactDir, 'brief.md');
    const allow = project.paths.allow.length ? project.paths.allow : ['the whole worktree, except the deny list'];
    const deny = [...project.paths.deny, '.git/', '.akoso/'];
    const checks = checkCommands(project, true);
    const skillsDir = join(project.repo, '.claude', 'skills');
    const skills = existsSync(skillsDir)
        ? readdirSync(skillsDir).filter((s) => existsSync(join(skillsDir, s, 'SKILL.md')))
        : [];
    const notes = join(b.artifactDir, 'notes.md');
    const quote = (list: string[]) => list.map((x) => `\`${x}\``).join(', ');
    const lines = [
        `# ${issue.key} — ${issue.title}`,
        '',
        `- Project: **${project.project}**`,
        `- Repo: \`${project.repo}\``,
        `- Worktree: \`${b.worktree}\``,
        `- Branch: \`${b.branch}\``,
        `- Base: \`${project.base_branch}\` at \`${b.baseSha}\``,
        `- Task source: \`${issue.sourceRef ?? issue.source}\``,
        '',
        '## Task',
        '',
        issue.body.trim() || issue.title,
        '',
        '## Acceptance criteria',
        '',
        ...(issue.acceptance.length ? issue.acceptance.map((a) => `- ${a}`) : ['- (none listed)']),
        '',
        ...whyLines(issue, b.goals ?? []),
    ];
    if (!issue.acceptance.length) {
        lines.push(
            "> The task has no explicit acceptance criteria. Treat the description plus the repo's",
            '> conventions as the contract; the verifier will derive concrete checks from them.',
            ''
        );
    }
    if (b.researchPath) {
        lines.push(
            '## Research',
            '',
            `Read \`${b.researchPath}\` before choosing a vendor, API or approach. It contains the`,
            'options, sources and the recommendation for this task. Do not guess vendor behaviour.',
            ''
        );
    }
    if (b.resumed || b.resumeNote) {
        lines.push(
            '## Resume',
            '',
            'This run is being resumed in an existing worktree. It may contain uncommitted work',
            'from a previous attempt. Inspect `git status` and `git diff` first, keep the useful',
            'parts, finish the task, run the checks, and commit.',
            ''
        );
        if (b.resumeNote) lines.push(`Instruction: ${b.resumeNote}`, '');
    }
    lines.push(
        '## Commands',
        '',
        `- Setup: ${quote(project.commands.setup) || '(none)'}`,
        `- Checks: ${quote(checks) || '(none configured)'}`,
        '',
        '## Rules',
        '',
        '- You are in a disposable git worktree. Commit your work; do not push or merge.',
        `- Allowed paths: ${quote(allow)}`,
        `- Never edit: ${quote(deny)}`,
        project.tasks.file ? `- Task file (do not edit): \`${project.tasks.file}\`` : '',
        `- If blocked, ask with \`akoso agent ask "…"\` or write the question to \`${notes}\` and stop.`,
        '- Use `akoso agent comment "…"` for decisions, `akoso agent issue new "…"` for follow-ups, and `akoso agent block KEY` to mark a blocker.',
        '- Follow `AGENTS.md` and the named skills.',
        '',
        '## Skills to read',
        '',
        ...(skills.length
            ? skills.map((s) => `- \`.claude/skills/${s}/SKILL.md\``)
            : ['- (none in this repo; follow `AGENTS.md` / `README.md`)']),
        '',
        '## Definition of done',
        '',
        '- Checks pass, new behaviour has tests, no unrelated changes, one concern per commit.'
    );
    mkdirSync(b.artifactDir, { recursive: true });
    writeFileSync(
        path,
        `${lines
            .filter((l, i, all) => !(l === '' && all[i - 1] === ''))
            .join('\n')
            .trimEnd()}\n`
    );
    return path;
}
