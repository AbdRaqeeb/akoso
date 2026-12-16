/** `akoso access`: list, grant and revoke per-project members. */

import { PROJECT_ROLES, type ProjectRole } from '@akoso/core';
import { appError } from '@akoso/shared';
import { cliAccess, cliAdmin } from '../auth';
import { usageError, withDatabase } from '../context';
import { output } from '../output';

const USAGE = `usage:
  akoso access <project>
  akoso access grant <project> <email> <owner|member|viewer>
  akoso access revoke <project> <email>`;

function parseRole(value: string | undefined): ProjectRole {
    if (value && (PROJECT_ROLES as readonly string[]).includes(value)) return value as ProjectRole;
    throw usageError(`role must be one of: ${PROJECT_ROLES.join(', ')}`);
}

function list(project: string | undefined): number {
    if (!project) throw usageError(USAGE);
    withDatabase((db) => {
        const members = cliAccess(db).members(project);
        if (!members.length) {
            output.log(`No members in ${project} yet.`);
            return;
        }
        for (const member of members) {
            const label =
                member.name && member.email
                    ? `${member.name} <${member.email}>`
                    : member.email || member.name || member.userId;
            output.log(`${label}  ${member.role}`);
        }
    });
    return 0;
}

function grant(project: string | undefined, email: string | undefined, roleInput: string | undefined): number {
    if (!project || !email) throw usageError(USAGE);
    const role = parseRole(roleInput);
    withDatabase((db) => {
        const access = cliAccess(db);
        const actor = cliAdmin(db);
        const member = access.grant(project, email, role, actor?.id ?? null);
        output.log(`Granted ${member.email ?? email} ${member.role} on ${project}`);
    });
    return 0;
}

function revoke(project: string | undefined, email: string | undefined): number {
    if (!project || !email) throw usageError(USAGE);
    withDatabase((db) => {
        const access = cliAccess(db);
        // Check the project first so an unknown project is reported as such.
        access.members(project);
        const target = access.userByEmail(email) ?? access.user(email);
        if (!target) throw appError('user/not-found', `no user ${email}; invite them first`);
        if (!access.revoke(project, target.id)) {
            throw appError('access/not-found', `${target.email} is not a member of ${project}`);
        }
        output.log(`Revoked ${target.email} from ${project}`);
    });
    return 0;
}

export function access(argv: string[]): number {
    const [sub, ...rest] = argv;
    if (sub === 'grant') return grant(rest[0], rest[1], rest[2]);
    if (sub === 'revoke') return revoke(rest[0], rest[1]);
    if (!sub) throw usageError(USAGE);
    return list(sub);
}
