/** Per-project secrets (T32): metadata is public, ciphertext/iv stay in the repository. */

import type { Database } from '@akoso/db';

export interface SecretMetadata {
    id: number;
    project: string;
    name: string;
    createdBy: string | null;
    updatedBy: string | null;
    createdAt: string;
    updatedAt: string;
}

/** A stored encrypted value. Never returned by the API or CLI. */
export interface StoredSecret extends SecretMetadata {
    ciphertext: string;
    iv: string;
}

export interface SecretUpsertInput {
    project: string;
    name: string;
    ciphertext: string;
    iv: string;
    actor?: string | null;
    at?: string;
}

export interface SecretRepository {
    list(project: string): SecretMetadata[];
    listStored(project: string): StoredSecret[];
    get(project: string, name: string): StoredSecret | undefined;
    upsert(input: SecretUpsertInput): SecretMetadata;
    remove(project: string, name: string): boolean;
}

export type SecretStore = { DB: Database };

export interface SetSecretInput {
    project: string;
    name: string;
    value: string;
    actor?: string | null;
}

export interface SecretServiceInput {
    secrets: SecretRepository;
    /** Override for tests; defaults to `<config>/secret.key`. */
    keyPath?: string;
}

/** A precomputed masker for secret values (longest values replaced first). */
export interface SecretMasker {
    text(text: string): string;
    data(value: unknown): unknown;
    isEmpty: boolean;
}

export type SecretValues = Record<string, string> | readonly string[];

export interface SecretService {
    list(project: string): SecretMetadata[];
    get(project: string, name: string): SecretMetadata | undefined;
    set(input: SetSecretInput): Promise<SecretMetadata>;
    remove(project: string, name: string): boolean;
    /** Decrypted name -> value map for spawning and masking. Empty when the project has no secrets. */
    resolveValues(project: string): Promise<Record<string, string>>;
}
