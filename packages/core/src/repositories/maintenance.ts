/** Maintenance SQL: VACUUM, VACUUM INTO snapshots and integrity checks. */

import type { Database } from '@akoso/db';
import type { MaintenanceRepository, MaintenanceStore } from '../types/maintenance';

const sqlString = (value: string): string => `'${value.replace(/'/g, "''")}'`;

export function newMaintenanceRepository({ DB }: MaintenanceStore): MaintenanceRepository {
    const db: Database = DB;

    function vacuum(): void {
        db.run('VACUUM');
    }

    function vacuumInto(path: string): void {
        if (!path) throw new Error('VACUUM INTO needs a destination path');
        db.run(`VACUUM INTO ${sqlString(path)}`);
    }

    function integrityCheck(): string[] {
        const rows = db.query('PRAGMA integrity_check').all() as Record<string, unknown>[];
        return rows.map((row) => String(Object.values(row)[0] ?? ''));
    }

    return { vacuum, vacuumInto, integrityCheck };
}
