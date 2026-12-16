/** Search SQL (T34): reads the FTS5 tables and returns hits grouped by kind. SQL only. */

import type { SearchHit, SearchKind, SearchOptions, SearchRepository, SearchResults } from '../types/search';
import { SEARCH_KINDS } from '../types/search';

/** Turn raw user text into a safe FTS5 query of quoted prefix terms. */
export function buildFtsQuery(input: string): string {
    const tokens = input.match(/[\p{L}\p{N}_]+/gu) ?? [];
    const unique: string[] = [];
    for (const token of tokens) {
        const lower = token.toLowerCase();
        if (!unique.includes(lower)) unique.push(lower);
        if (unique.length >= 12) break;
    }
    if (!unique.length) return '';
    return unique.map((token) => `"${token.replace(/"/g, '""')}"*`).join(' AND ');
}

function cleanSnippet(value: unknown): string {
    if (typeof value !== 'string') return '';
    return value.replace(/\s+/g, ' ').trim();
}

export function newSearchRepository({ DB }: { DB: import('@akoso/db').Database }): SearchRepository {
    const db = DB;

    function selectedKinds(kinds: readonly SearchKind[] | undefined): SearchKind[] {
        if (!kinds) return [...SEARCH_KINDS];
        return SEARCH_KINDS.filter((kind) => kinds.includes(kind));
    }

    function search(query: string, options: SearchOptions): SearchResults {
        const empty: SearchResults = { issues: [], runs: [], comments: [], agents: [] };
        const match = buildFtsQuery(String(query ?? ''));
        if (!match) return empty;
        const projects = [...new Set((options.projects ?? []).filter(Boolean))];
        if (!projects.length) return empty;
        const limit =
            options.limit !== undefined && Number.isFinite(options.limit)
                ? Math.max(1, Math.min(50, Math.floor(options.limit)))
                : 5;
        const kinds = new Set(selectedKinds(options.kinds));
        const placeholders = projects.map(() => '?').join(', ');

        if (kinds.has('issues')) {
            const rows = db
                .query(
                    `SELECT f.rowid AS id, f.project, f.key, f.title, f.labels,
                        snippet(issues_fts, -1, '[', ']', '…', 16) AS snippet,
                        i.status, i.updated_at AS timestamp
                     FROM issues_fts f
                     JOIN issues i ON i.id = f.rowid
                     WHERE issues_fts MATCH ? AND f.project IN (${placeholders})
                     ORDER BY bm25(issues_fts), f.rowid
                     LIMIT ?`
                )
                .all(match, ...projects, limit) as {
                id: number;
                project: string;
                key: string;
                title: string;
                labels: string;
                snippet: string | null;
                status: string;
                timestamp: string;
            }[];
            empty.issues = rows.map(
                (row): SearchHit => ({
                    kind: 'issues',
                    id: row.id,
                    project: row.project,
                    issueKey: row.key,
                    title: row.title,
                    snippet: cleanSnippet(row.snippet) || row.title,
                    timestamp: row.timestamp,
                    status: row.status,
                })
            );
        }

        if (kinds.has('runs')) {
            const rows = db
                .query(
                    `SELECT f.rowid AS id, f.project, f.task, f.agent, f.state,
                        CASE WHEN json_valid(r.data) THEN COALESCE(json_extract(r.data, '$.title'), '') ELSE '' END AS run_title,
                        CASE WHEN json_valid(r.data) THEN COALESCE(json_extract(r.data, '$.summary'), '') ELSE '' END AS summary,
                        COALESCE(i.title, '') AS issue_title,
                        r.updated_at AS timestamp
                     FROM runs_fts f
                     JOIN runs r ON r.id = f.rowid
                     LEFT JOIN issues i ON i.id = r.issue_id
                     WHERE runs_fts MATCH ? AND f.project IN (${placeholders})
                     ORDER BY bm25(runs_fts), f.rowid DESC
                     LIMIT ?`
                )
                .all(match, ...projects, limit) as {
                id: number;
                project: string;
                task: string;
                agent: string | null;
                run_title: string | null;
                summary: string | null;
                issue_title: string | null;
                state: string;
                timestamp: string;
            }[];
            empty.runs = rows.map((row): SearchHit => {
                const runTitle = cleanSnippet(row.run_title);
                const issueTitle = cleanSnippet(row.issue_title);
                const task = cleanSnippet(row.task);
                const fallback =
                    runTitle || issueTitle || task || (row.agent ? `heartbeat · ${row.agent}` : `run #${row.id}`);
                return {
                    kind: 'runs',
                    id: row.id,
                    runId: row.id,
                    project: row.project,
                    task: row.task,
                    title: fallback,
                    snippet: cleanSnippet(row.summary),
                    timestamp: row.timestamp,
                    status: row.state,
                    ...(row.agent ? { agentName: row.agent } : {}),
                };
            });
        }

        if (kinds.has('comments')) {
            const rows = db
                .query(
                    `SELECT f.rowid AS id, f.project, f.issue_id, f.issue_key, f.issue_title, f.author,
                        snippet(comments_fts, -1, '[', ']', '…', 16) AS snippet,
                        c.created_at AS timestamp
                     FROM comments_fts f
                     JOIN comments c ON c.id = f.rowid
                     WHERE comments_fts MATCH ? AND f.project IN (${placeholders})
                     ORDER BY bm25(comments_fts), f.rowid DESC
                     LIMIT ?`
                )
                .all(match, ...projects, limit) as {
                id: number;
                project: string;
                issue_id: number;
                issue_key: string;
                issue_title: string;
                author: string;
                snippet: string | null;
                timestamp: string;
            }[];
            empty.comments = rows.map(
                (row): SearchHit => ({
                    kind: 'comments',
                    id: row.id,
                    commentId: row.id,
                    project: row.project,
                    issueKey: row.issue_key,
                    title: row.issue_title,
                    snippet: cleanSnippet(row.snippet) || row.issue_title,
                    timestamp: row.timestamp,
                    author: row.author,
                })
            );
        }

        if (kinds.has('agents')) {
            const rows = db
                .query(
                    `SELECT f.rowid AS id, f.project, f.name, f.role, f.runner, f.model,
                        snippet(agents_fts, -1, '[', ']', '…', 16) AS snippet,
                        a.updated_at AS timestamp
                     FROM agents_fts f
                     JOIN agents a ON a.rowid = f.rowid
                     WHERE agents_fts MATCH ? AND f.project IN (${placeholders})
                     ORDER BY bm25(agents_fts), f.rowid
                     LIMIT ?`
                )
                .all(match, ...projects, limit) as {
                id: number;
                project: string;
                name: string;
                role: string;
                runner: string;
                model: string;
                snippet: string | null;
                timestamp: string;
            }[];
            empty.agents = rows.map(
                (row): SearchHit => ({
                    kind: 'agents',
                    id: row.id,
                    project: row.project,
                    agentName: row.name,
                    title: row.name,
                    snippet: cleanSnippet(row.snippet) || `${row.name} · ${row.role}`,
                    timestamp: row.timestamp,
                    role: row.role,
                    runner: row.runner,
                    model: row.model,
                })
            );
        }

        return empty;
    }

    return { search };
}
