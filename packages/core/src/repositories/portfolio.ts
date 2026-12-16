/** Portfolio SQL: portfolios, their projects and mission linkage. No access or overview logic. */

import type { Database } from '@akoso/db';
import { appError, nowIso } from '@akoso/shared';
import type { Portfolio, PortfolioProjectRow, PortfolioRepository } from '../types/portfolio';
import { DEFAULT_PORTFOLIO_ID } from '../types/portfolio';

interface Row {
    id: string;
    name: string;
    description: string;
    created_by: string | null;
    updated_by: string | null;
    created_at: string;
    updated_at: string;
}

interface ProjectRow {
    name: string;
    path: string;
    mode: string;
    portfolio_id: string;
}

const toPortfolio = (row: Row): Portfolio => ({
    id: row.id,
    name: row.name,
    description: row.description,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
});

export function newPortfolioRepository({ DB }: { DB: Database }): PortfolioRepository {
    const db = DB;

    function get(id: string): Portfolio | null {
        const row = db.query('SELECT * FROM portfolios WHERE id = ?').get(id) as Row | null;
        return row ? toPortfolio(row) : null;
    }

    function require(id: string): Portfolio {
        const found = get(id);
        if (!found) throw appError('portfolio/not-found', `no portfolio ${id}`);
        return found;
    }

    function findByTarget(target: string): Portfolio | null {
        const value = target.trim();
        if (!value) return null;
        if (value.toLowerCase() === DEFAULT_PORTFOLIO_ID) {
            const fallback = get(DEFAULT_PORTFOLIO_ID);
            if (fallback) return fallback;
        }
        const exact = get(value);
        if (exact) return exact;
        const row = db.query('SELECT * FROM portfolios WHERE lower(name) = lower(?)').get(value) as Row | null;
        return row ? toPortfolio(row) : null;
    }

    function list(): Portfolio[] {
        const rows = db
            .query("SELECT * FROM portfolios ORDER BY CASE WHEN id = 'default' THEN 0 ELSE 1 END, lower(name), id")
            .all() as Row[];
        return rows.map(toPortfolio);
    }

    function create(input: { id: string; name: string; description: string; createdBy?: string | null }): Portfolio {
        const now = nowIso();
        db.run(
            `INSERT INTO portfolios (id, name, description, created_by, updated_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [input.id, input.name, input.description, input.createdBy ?? null, input.createdBy ?? null, now, now]
        );
        return require(input.id);
    }

    function update(id: string, patch: { name?: string; description?: string; updatedBy?: string | null }): Portfolio {
        const before = require(id);
        const sets: string[] = [];
        const args: (string | null)[] = [];
        if (patch.name !== undefined) {
            sets.push('name = ?');
            args.push(patch.name);
        }
        if (patch.description !== undefined) {
            sets.push('description = ?');
            args.push(patch.description);
        }
        sets.push('updated_by = ?', 'updated_at = ?');
        args.push(patch.updatedBy === undefined ? before.updatedBy : patch.updatedBy, nowIso());
        db.run(`UPDATE portfolios SET ${sets.join(', ')} WHERE id = ?`, [...args, id]);
        return require(id);
    }

    function remove(id: string): boolean {
        return db.run('DELETE FROM portfolios WHERE id = ?', [id]).changes > 0;
    }

    function projects(id: string): PortfolioProjectRow[] {
        const rows = db
            .query('SELECT name, path, mode, portfolio_id FROM projects WHERE portfolio_id = ? ORDER BY name')
            .all(id) as ProjectRow[];
        return rows.map((row) => ({
            name: row.name,
            path: row.path,
            mode: row.mode,
            portfolioId: row.portfolio_id,
        }));
    }

    function projectExists(project: string): boolean {
        return Boolean(db.query('SELECT 1 AS hit FROM projects WHERE name = ?').get(project));
    }

    function projectPortfolio(project: string): string | null {
        const row = db.query('SELECT portfolio_id FROM projects WHERE name = ?').get(project) as {
            portfolio_id: string | null;
        } | null;
        return row?.portfolio_id ?? null;
    }

    function setProjectPortfolio(project: string, portfolioId: string): void {
        const result = db.run('UPDATE projects SET portfolio_id = ?, updated_at = ? WHERE name = ?', [
            portfolioId,
            nowIso(),
            project,
        ]);
        if (result.changes === 0) throw appError('portfolio/not-found', `no project ${project}`);
    }

    return {
        get,
        require,
        findByTarget,
        list,
        create,
        update,
        delete: remove,
        projects,
        projectExists,
        projectPortfolio,
        setProjectPortfolio,
    };
}
