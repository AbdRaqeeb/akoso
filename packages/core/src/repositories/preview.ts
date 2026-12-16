/** Preview rows: SQL only. */

import type { Database } from '@akoso/db';
import { nowIso } from '@akoso/shared';
import type { Preview, PreviewRepository, PreviewSave } from '../types/preview';

interface PreviewRow {
    project: string;
    pid: number | null;
    port: number;
    command: string;
    url: string;
    cwd: string | null;
    status: string;
    error: string | null;
    log_path: string;
    started_at: string | null;
    updated_at: string;
}

const toPreview = (r: PreviewRow): Preview => ({
    project: r.project,
    pid: r.pid,
    port: r.port,
    command: r.command,
    url: r.url,
    cwd: r.cwd,
    status: r.status,
    error: r.error,
    logPath: r.log_path,
    startedAt: r.started_at,
    updatedAt: r.updated_at,
});

export function newPreviewRepository({ DB }: { DB: Database }): PreviewRepository {
    const db = DB;

    function get(project: string): Preview | undefined {
        const row = db.query('SELECT * FROM previews WHERE project = ?').get(project) as PreviewRow | null;
        return row ? toPreview(row) : undefined;
    }

    function list(): Preview[] {
        const rows = db.query('SELECT * FROM previews ORDER BY project').all() as PreviewRow[];
        return rows.map(toPreview);
    }

    function save(input: PreviewSave): Preview {
        const updatedAt = input.updatedAt ?? nowIso();
        const row = db
            .query(
                `INSERT INTO previews (project, pid, port, command, url, cwd, status, error, log_path, started_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(project) DO UPDATE SET
                    pid = excluded.pid,
                    port = excluded.port,
                    command = excluded.command,
                    url = excluded.url,
                    cwd = excluded.cwd,
                    status = excluded.status,
                    error = excluded.error,
                    log_path = excluded.log_path,
                    started_at = excluded.started_at,
                    updated_at = excluded.updated_at
                 RETURNING *`
            )
            .get(
                input.project,
                input.pid,
                input.port,
                input.command,
                input.url,
                input.cwd,
                input.status,
                input.error,
                input.logPath,
                input.startedAt,
                updatedAt
            ) as PreviewRow;
        return toPreview(row);
    }

    function remove(project: string): boolean {
        return db.run('DELETE FROM previews WHERE project = ?', [project]).changes > 0;
    }

    return { get, list, save, remove };
}
