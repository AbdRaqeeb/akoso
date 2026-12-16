/**
 * External agent sessions: merge what runner adapters see, match each session
 * to a registered project by cwd, and hide project data the user cannot see.
 *
 * Access choice: matched sessions follow `visibleProjects(user)`. Sessions in
 * unregistered folders carry local machine data not tied to a project, so
 * they are only listed for instance admins; everyone else never sees them.
 */

import { existsSync } from 'node:fs';
import { join, sep } from 'node:path';
import type { ExternalSessionDetail } from '@akoso/adapter-sdk';
import { appError, logger, nowIso, realPath } from '@akoso/shared';
import type { AccessUser } from '../types/access';
import type {
    SessionDetail,
    SessionInfo,
    SessionList,
    SessionListOptions,
    SessionService,
    SessionServiceInput,
} from '../types/session';
import { isInstanceAdmin } from './access';

function normalizePath(path: string): string {
    const real = realPath(path);
    return process.platform === 'win32' ? real.toLowerCase() : real;
}

function isInside(cwd: string, root: string): boolean {
    return cwd === root || cwd.startsWith(`${root}${sep}`);
}

function sessionOrder(a: SessionInfo, b: SessionInfo): number {
    if (a.live !== b.live) return a.live ? -1 : 1;
    return String(a.updated ?? '').localeCompare(String(b.updated ?? ''));
}

export function newSessionService(input: SessionServiceInput): SessionService {
    function matchProject(cwd: string, projects: { name: string; path: string }[]): string | null {
        if (!cwd) return null;
        const here = normalizePath(cwd);
        const sorted = projects
            .map((project) => ({ name: project.name, path: normalizePath(project.path) }))
            .sort((a, b) => b.path.length - a.path.length);
        return sorted.find((project) => isInside(here, project.path))?.name ?? null;
    }

    async function listRaw(): Promise<SessionInfo[]> {
        const all: SessionInfo[] = [];
        for (const adapter of input.registry.runners.values()) {
            if (typeof adapter.sessions !== 'function') continue;
            try {
                const sessions = await adapter.sessions().list();
                for (const session of sessions) {
                    all.push({ ...session, runner: adapter.id, runnerName: adapter.displayName, project: null });
                }
            } catch (error) {
                logger.warn({ runner: adapter.id, err: error }, 'could not list external sessions');
            }
        }
        return all;
    }

    async function detailRaw(
        id: string
    ): Promise<{ session: ExternalSessionDetail; runner: string; runnerName: string } | null> {
        for (const adapter of input.registry.runners.values()) {
            if (typeof adapter.sessions !== 'function') continue;
            try {
                const detail = await adapter.sessions().detail(id);
                if (detail) return { session: detail, runner: adapter.id, runnerName: adapter.displayName };
            } catch (error) {
                logger.warn({ runner: adapter.id, session: id, err: error }, 'could not read external session');
            }
        }
        return null;
    }

    async function list(user: AccessUser, options: SessionListOptions = {}): Promise<SessionList> {
        const projects = input.projects();
        const visible = new Set(input.visibleProjects(user));
        const admin = isInstanceAdmin(user);
        const sessions: SessionInfo[] = [];
        const unregistered: SessionInfo[] = [];
        for (const raw of await listRaw()) {
            const project = matchProject(raw.cwd, projects);
            if (project) {
                if (!visible.has(project)) continue;
                if (options.project && options.project !== project) continue;
                sessions.push({ ...raw, project });
                continue;
            }
            if (options.project || !admin) continue;
            if (!raw.cwd || !existsSync(join(raw.cwd, '.git'))) continue;
            unregistered.push({ ...raw, project: null });
        }
        sessions.sort(sessionOrder);
        unregistered.sort(sessionOrder);
        return { sessions, unregistered, at: nowIso() };
    }

    async function detail(user: AccessUser, id: string): Promise<SessionDetail> {
        const found = await detailRaw(id);
        if (!found) throw appError('session/not-found', `no session ${id}`);
        const project = matchProject(found.session.cwd, input.projects());
        if (project) {
            if (!input.visibleProjects(user).includes(project)) {
                throw appError('session/not-found', `no session ${id}`);
            }
        } else if (!isInstanceAdmin(user)) {
            throw appError('session/not-found', `no session ${id}`);
        }
        return { ...found.session, project, runner: found.runner, runnerName: found.runnerName };
    }

    return { list, detail };
}
