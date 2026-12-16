/** Auth-owned SQL: pending invitations in better-auth's verification table and API key rows. */

import type { Database } from '@akoso/db';

export interface VerificationRow {
    id: string;
    identifier: string;
    value: string;
    expiresAt: string | Date;
    createdAt: string | Date;
    updatedAt: string | Date;
}

export interface ApiKeyRow {
    id: string;
    name: string | null;
    start: string | null;
    prefix: string | null;
    referenceId: string;
    createdAt: string | Date;
    lastRequest: string | Date | null;
    enabled: number | boolean | null;
    expiresAt: string | Date | null;
    userName: string | null;
    userEmail: string | null;
}

export interface AuthRepository {
    listInviteVerifications(): VerificationRow[];
    listApiKeys(): ApiKeyRow[];
    deleteApiKey(id: string): boolean;
    deleteApiKeysForUser(userId: string): void;
    countApiKeysForUser(userId: string): number;
}

function asRow(row: Record<string, unknown>): VerificationRow {
    return {
        id: String(row.id),
        identifier: String(row.identifier),
        value: String(row.value),
        expiresAt: row.expiresAt as string | Date,
        createdAt: row.createdAt as string | Date,
        updatedAt: row.updatedAt as string | Date,
    };
}

export function newAuthRepository({ db }: { db: Database }): AuthRepository {
    function listInviteVerifications(): VerificationRow[] {
        const rows = db
            .query(
                `SELECT id, identifier, value, "expiresAt", "createdAt", "updatedAt"
                 FROM verification
                 WHERE identifier LIKE 'invite:%'
                 ORDER BY "createdAt" DESC`
            )
            .all() as Record<string, unknown>[];
        return rows.map(asRow);
    }

    function listApiKeys(): ApiKeyRow[] {
        const rows = db
            .query(
                `SELECT a.id, a.name, a.start, a.prefix, a."referenceId", a."createdAt", a."lastRequest",
                        a.enabled, a."expiresAt", u.name AS user_name, u.email AS user_email
                 FROM apikey a
                 LEFT JOIN "user" u ON u.id = a."referenceId"
                 ORDER BY a."createdAt" DESC, a.id`
            )
            .all() as Record<string, unknown>[];
        return rows.map((row) => ({
            id: String(row.id),
            name: (row.name as string | null) ?? null,
            start: (row.start as string | null) ?? null,
            prefix: (row.prefix as string | null) ?? null,
            referenceId: String(row.referenceId),
            createdAt: row.createdAt as string | Date,
            lastRequest: (row.lastRequest as string | Date | null) ?? null,
            enabled: (row.enabled as number | boolean | null) ?? null,
            expiresAt: (row.expiresAt as string | Date | null) ?? null,
            userName: (row.user_name as string | null) ?? null,
            userEmail: (row.user_email as string | null) ?? null,
        }));
    }

    function deleteApiKey(id: string): boolean {
        return db.run('DELETE FROM apikey WHERE id = ?', [id]).changes > 0;
    }

    function deleteApiKeysForUser(userId: string): void {
        db.run('DELETE FROM apikey WHERE "referenceId" = ?', [userId]);
    }

    function countApiKeysForUser(userId: string): number {
        const row = db.query('SELECT COUNT(*) AS n FROM apikey WHERE "referenceId" = ?').get(userId) as { n: number };
        return row.n;
    }

    return {
        listInviteVerifications,
        listApiKeys,
        deleteApiKey,
        deleteApiKeysForUser,
        countApiKeysForUser,
    };
}
