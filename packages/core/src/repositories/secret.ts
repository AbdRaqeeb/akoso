/** Secret SQL: the `secrets` table. SQL only; values arrive already encrypted. */

import { nowIso } from '@akoso/shared';
import type { SecretMetadata, SecretRepository, SecretStore, SecretUpsertInput, StoredSecret } from '../types/secret';

interface Row {
    id: number;
    project: string;
    name: string;
    ciphertext: string;
    iv: string;
    created_by: string | null;
    updated_by: string | null;
    created_at: string;
    updated_at: string;
}

function metadata(row: Row): SecretMetadata {
    return {
        id: row.id,
        project: row.project,
        name: row.name,
        createdBy: row.created_by,
        updatedBy: row.updated_by,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

function stored(row: Row): StoredSecret {
    return { ...metadata(row), ciphertext: row.ciphertext, iv: row.iv };
}

export function newSecretRepository({ DB }: SecretStore): SecretRepository {
    const db = DB;

    function list(project: string): SecretMetadata[] {
        const rows = db
            .query(
                `SELECT id, project, name, created_by, updated_by, created_at, updated_at
                 FROM secrets WHERE project = ? ORDER BY name`
            )
            .all(project) as Row[];
        return rows.map(metadata);
    }

    function listStored(project: string): StoredSecret[] {
        const rows = db.query('SELECT * FROM secrets WHERE project = ? ORDER BY name').all(project) as Row[];
        return rows.map(stored);
    }

    function get(project: string, name: string): StoredSecret | undefined {
        const row = db.query('SELECT * FROM secrets WHERE project = ? AND name = ?').get(project, name) as Row | null;
        return row ? stored(row) : undefined;
    }

    function upsert(input: SecretUpsertInput): SecretMetadata {
        const at = input.at ?? nowIso();
        const actor = input.actor ?? null;
        const row = db
            .query(
                `INSERT INTO secrets (
                    project, name, ciphertext, iv, created_by, updated_by, created_at, updated_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(project, name) DO UPDATE SET
                    ciphertext = excluded.ciphertext,
                    iv = excluded.iv,
                    updated_by = excluded.updated_by,
                    updated_at = excluded.updated_at
                 RETURNING *`
            )
            .get(input.project, input.name, input.ciphertext, input.iv, actor, actor, at, at) as Row;
        return metadata(row);
    }

    function remove(project: string, name: string): boolean {
        return db.run('DELETE FROM secrets WHERE project = ? AND name = ?', [project, name]).changes > 0;
    }

    return { list, listStored, get, upsert, remove };
}
