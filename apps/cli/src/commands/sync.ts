import { parseArgs } from 'node:util';
import { listProjects, loadProject, type ResolvedProject } from '@akoso/config';
import { newIssueServiceFromDb, syncSource } from '@akoso/core';
import { builtins, resolveProject, withDatabase } from '../context';
import { output } from '../output';

/** Options a source adapter gets: the project's `tasks` block. */
export const sourceContext = (project: ResolvedProject) => ({
    repo: project.repo,
    options: { ...project.tasks } as Record<string, unknown>,
});

/** akoso sync [project] [--all]: import tasks from each project's source into issues. */
export async function sync(argv: string[]): Promise<number> {
    const { values, positionals } = parseArgs({
        args: argv,
        options: { all: { type: 'boolean' } },
        allowPositionals: true,
    });
    const registry = builtins();
    let failed = false;
    await withDatabase(async (db) => {
        const projects = values.all
            ? listProjects(db)
                  .filter((p) => p.mode === 'managed')
                  .map((p) => loadProject(p.path))
            : [resolveProject(db, positionals[0])];
        const issues = newIssueServiceFromDb({ DB: db, bus: registry.bus });
        for (const project of projects) {
            const sourceId = project.tasks.source;
            if (!sourceId || sourceId === 'native') {
                output.log(`${project.project}: native issues only, nothing to sync`);
                continue;
            }
            try {
                const result = await syncSource(
                    db,
                    issues,
                    project.project,
                    registry.source(sourceId),
                    sourceContext(project)
                );
                const parts = [
                    `${result.created.length} new`,
                    `${result.updated.length} updated`,
                    `${result.moved.length} moved`,
                    result.replies.length ? `${result.replies.length} replies` : '',
                    result.skipped.length
                        ? `${result.skipped.length} skipped (key used by another source: ${result.skipped.join(', ')})`
                        : '',
                ].filter(Boolean);
                output.log(`${project.project}: ${sourceId} → ${parts.join(', ')}`);
                for (const move of result.moved) output.log(`  ${move}`);
            } catch (error) {
                failed = true;
                output.error(
                    `${project.project}: sync from ${sourceId} failed: ${error instanceof Error ? error.message : String(error)}`
                );
            }
        }
    });
    return failed ? 1 : 0;
}
