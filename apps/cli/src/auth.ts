/**
 * CLI access to auth and project access: the CLI talks to the same database
 * directly as the instance admin when there is one.
 */

import { type AuthAdmin, type AuthBundle, newAuth, newAuthAdmin, newLogEmailService } from '@akoso/auth';
import { loadSettings } from '@akoso/config';
import {
    type AccessService,
    type AccessUserRow,
    isInstanceAdmin,
    newAccessRepository,
    newAccessService,
} from '@akoso/core';
import type { Database } from '@akoso/db';
import { output } from './output';

export interface CliAuth {
    bundle: AuthBundle;
    admin: AuthAdmin;
    access: AccessService;
}

/** Access service over the database (no better-auth instance needed). */
export function cliAccess(db: Database): AccessService {
    return newAccessService({ access: newAccessRepository({ DB: db }) });
}

/** The instance admin, if setup has completed. */
export function cliAdmin(db: Database): AccessUserRow | null {
    return cliAccess(db).users().find(isInstanceAdmin) ?? null;
}

/** Put a newly registered project in the admin's workspace and make the admin its owner. */
export function claimProject(db: Database, project: string): void {
    const access = cliAccess(db);
    const admin = access.users().find(isInstanceAdmin);
    if (!admin) return; // no admin yet: setup claims unowned projects once the admin exists
    access.ensureDefaultWorkspace(admin);
    access.assignProjectOwner(project, admin.id, admin.id);
}

export function newCliAuth(db: Database, options: { printEmail?: boolean } = {}): CliAuth {
    const config = loadSettings();
    const email = newLogEmailService(options.printEmail ? { print: (message) => output.log(message) } : {});
    const bundle = newAuth({ db, config, email });
    const access = cliAccess(db);
    const admin = newAuthAdmin({ db, bundle, access });
    return { bundle, admin, access };
}
