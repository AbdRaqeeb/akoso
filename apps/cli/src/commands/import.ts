/** `akoso import aroom`: read aroom's registry, issues, blocked states and last runs. */

import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { getProject, registerProject } from '@akoso/config';
import { createRepositories, type IssueService, newIssueServiceFromDb, type Repository, syncSource } from '@akoso/core';
import { isAppError, nowIso } from '@akoso/shared';
import { aroomRunKey, readAroomProject, readAroomRegistry, resolveAroomRegistryPath } from '../aroom';
import { claimProject } from '../auth';
import { builtins, usageError, withDatabase } from '../context';
import { output } from '../output';

interface Counts {
    projects: number;
    projectsExisting: number;
    issues: number;
    issuesSkipped: number;
    blocked: number;
    blockedSkipped: number;
    runs: number;
    runsSkipped: number;
}

const emptyCounts = (): Counts => ({
    projects: 0,
    projectsExisting: 0,
    issues: 0,
    issuesSkipped: 0,
    blocked: 0,
    blockedSkipped: 0,
    runs: 0,
    runsSkipped: 0,
});

function validVerdict(value: unknown): 'PASS' | 'FAIL' | null {
    return value === 'PASS' || value === 'FAIL' ? value : null;
}

function isoString(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() ? value : undefined;
}

/** Import one aroom last-run snapshot. Returns false when the same snapshot was already imported. */
function importRunHistory(
    repo: Repository,
    project: string,
    issues: IssueService,
    entry: ReturnType<typeof readAroomProject>['runs'][number]
): boolean {
    const run = entry.run;
    const task = (typeof run.task === 'string' && run.task.trim()) || entry.folder;
    if (!task) return false;
    const sourceKey = aroomRunKey(entry);
    const existing = repo.run
        .list({ project, task, limit: 1000 })
        .find((candidate) => candidate.data.imported_from === 'aroom' && candidate.data.aroom_key === sourceKey);
    const state = isoString(run.state) ?? 'unknown';
    const step = isoString(run.step) ?? null;
    const verdict = validVerdict(run.verdict);
    const costRaw = typeof run.cost_usd === 'number' ? run.cost_usd : Number(run.cost_usd ?? 0);
    const costUsd = Number.isFinite(costRaw) ? costRaw : 0;
    const now = nowIso();
    const startedAt = isoString(run.started) ?? isoString(run.updated) ?? now;
    const updatedAt = isoString(run.updated) ?? isoString(run.finished) ?? startedAt;
    const finishedAt = isoString(run.finished) ?? null;
    const data: Record<string, unknown> = {
        title: typeof run.title === 'string' ? run.title : (issues.get(project, task)?.title ?? ''),
        verdict,
        step,
        error: typeof run.error === 'string' ? run.error : null,
        issues: typeof run.issues === 'string' ? run.issues : null,
        checks: run.checks && typeof run.checks === 'object' ? run.checks : {},
        merge: run.merge ?? null,
        imported_from: 'aroom',
        aroom_key: sourceKey,
        aroom_run_id: typeof run.run_id === 'string' ? run.run_id : null,
        aroom_state: state,
        aroom_verdict: verdict,
        aroom_cost_usd: costUsd,
        aroom_run_dir: typeof run.run_dir === 'string' ? run.run_dir : null,
        aroom_branch: typeof run.branch === 'string' ? run.branch : null,
        aroom_worktree: typeof run.worktree === 'string' ? run.worktree : null,
    };
    if (typeof run.round === 'number') data.round = run.round;
    const issue = issues.get(project, task);
    if (existing) {
        const unchanged =
            existing.state === state &&
            existing.step === step &&
            existing.costUsd === costUsd &&
            existing.startedAt === startedAt &&
            existing.updatedAt === updatedAt &&
            existing.finishedAt === finishedAt &&
            existing.data.verdict === verdict &&
            existing.data.error === data.error;
        if (unchanged) return false;
        repo.run.replaceHistory(existing.id, {
            state,
            step,
            data,
            costUsd,
            startedAt,
            updatedAt,
            finishedAt,
        });
        repo.cost.deleteForRun(existing.id);
        if (costUsd > 0) {
            repo.cost.insertHistory({
                ts: finishedAt ?? updatedAt,
                project,
                task,
                runId: existing.id,
                agent: 'aroom',
                runner: 'aroom',
                costUsd,
            });
        }
        return true;
    }
    const created = repo.run.create({
        project,
        task,
        issueId: issue?.id ?? null,
        state,
        step: step ?? undefined,
        data,
        costUsd,
        startedAt,
        updatedAt,
        finishedAt,
    });
    if (costUsd > 0) {
        repo.cost.insertHistory({
            ts: finishedAt ?? updatedAt,
            project,
            task,
            runId: created.id,
            agent: 'aroom',
            runner: 'aroom',
            costUsd,
        });
    }
    return true;
}

/** akoso import aroom [--from PATH] */
export async function importCommand(argv: string[]): Promise<number> {
    const [sub, ...rest] = argv;
    if (!sub || sub === 'help' || sub === '--help') {
        output.log('Usage: akoso import aroom [--from <registry.json or config dir>]');
        return sub ? 0 : 2;
    }
    if (sub !== 'aroom') throw usageError(`unknown import source: ${sub} (only "aroom" is supported)`);
    const { values } = parseArgs({
        args: rest,
        options: { from: { type: 'string' } },
    });
    const registryPath = resolveAroomRegistryPath(values.from);
    let entries: ReturnType<typeof readAroomRegistry>;
    try {
        entries = readAroomRegistry(registryPath);
    } catch (error) {
        throw usageError(error instanceof Error ? error.message : String(error), 1);
    }
    const totals = emptyCounts();
    const registry = builtins();
    let failed = false;
    await withDatabase(async (db) => {
        const repos = createRepositories(db);
        const issues = newIssueServiceFromDb({ DB: db, bus: registry.bus });
        for (const entry of entries) {
            const projectName = entry.name;
            if (!existsSync(entry.path)) {
                output.error(`${projectName}: repository not found at ${entry.path}; skipped`);
                failed = true;
                continue;
            }
            try {
                const existing = getProject(db, projectName);
                const registered = registerProject(db, entry.path, projectName, 'managed');
                claimProject(db, registered.name);
                if (existing) totals.projectsExisting++;
                else totals.projects++;
                const local = emptyCounts();
                const data = readAroomProject(registered.path);
                if (data.configured && data.tasks) {
                    const source = registry.source(data.tasks.adapter);
                    const result = await syncSource(db, issues, registered.name, source, {
                        repo: registered.path,
                        options: data.tasks.options,
                    });
                    const touched = new Set([
                        ...result.created,
                        ...result.updated,
                        ...result.moved.map((move) => move.split(' ')[0] as string),
                    ]);
                    const imported = touched.size;
                    const totalForSource = issues.list({ project: registered.name, source: source.id }).length;
                    const skipped = result.skipped.length + Math.max(0, totalForSource - imported);
                    local.issues += imported;
                    local.issuesSkipped += skipped;
                    totals.issues += imported;
                    totals.issuesSkipped += skipped;

                    for (const blocked of data.blocked) {
                        const issue = issues.get(registered.name, blocked.key);
                        if (!issue || issue.status === 'done' || issue.status === 'cancelled') {
                            local.blockedSkipped++;
                            totals.blockedSkipped++;
                            continue;
                        }
                        const unchanged =
                            issue.status === 'blocked' &&
                            issue.blockedReason === blocked.reason &&
                            (issue.blockedAt ?? null) === blocked.at;
                        if (unchanged) {
                            local.blockedSkipped++;
                            totals.blockedSkipped++;
                            continue;
                        }
                        issues.update(registered.name, blocked.key, {
                            status: 'blocked',
                            blockedReason: blocked.reason,
                            blockedAt: blocked.at,
                        });
                        local.blocked++;
                        totals.blocked++;
                    }

                    for (const runEntry of data.runs) {
                        if (importRunHistory(repos, registered.name, issues, runEntry)) {
                            local.runs++;
                            totals.runs++;
                        } else {
                            local.runsSkipped++;
                            totals.runsSkipped++;
                        }
                    }
                }
                output.log(
                    `${registered.name}: issues ${local.issues} imported, ${local.issuesSkipped} skipped · blocked ${local.blocked} imported, ${local.blockedSkipped} skipped · runs ${local.runs} imported, ${local.runsSkipped} skipped`
                );
            } catch (error) {
                failed = true;
                const message = isAppError(error) || error instanceof Error ? error.message : String(error);
                output.error(`${projectName}: import failed: ${message}`);
            }
        }
    });
    output.log(
        `Imported aroom from ${registryPath}: ${totals.projects} projects (${totals.projectsExisting} already registered), ` +
            `issues ${totals.issues} imported / ${totals.issuesSkipped} skipped, blocked ${totals.blocked} imported / ${totals.blockedSkipped} skipped, ` +
            `runs ${totals.runs} imported / ${totals.runsSkipped} skipped`
    );
    return failed ? 1 : 0;
}
