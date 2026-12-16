/** Skills HTTP routes: read-only list of the shared library and visible repo skills. */

import { existsSync } from 'node:fs';
import { getProject, listProjects } from '@akoso/config';
import type { Skill } from '@akoso/core';
import type { Context } from 'hono';
import { bad, serverErrorResponse, successResponse } from '../lib/response';
import type { Router, Server } from '../types';
import { HttpStatusCode } from '../types/enums';
import { currentUser } from './context';

export function skillsHttpService(server: Server) {
    function registerSkillRoutes(router: Router) {
        router.get('/skills', list);
    }

    function projectsFor(context: Context): { name: string; path: string }[] {
        const user = currentUser(context);
        const requested = (context.req.query('project') ?? '').trim();
        if (requested) {
            server.access.assertCan(user, requested, 'view');
            const row = getProject(server.db, requested);
            if (!row) throw bad(`unknown project: ${requested}`, HttpStatusCode.NotFound);
            return [{ name: row.name, path: row.path }];
        }
        const visible = new Set(server.access.visibleProjects(user));
        return listProjects(server.db)
            .filter((row) => visible.has(row.name))
            .map((row) => ({ name: row.name, path: row.path }));
    }

    function list(context: Context) {
        try {
            const projects = projectsFor(context);
            const skills = server.services.skills.list({ projects });
            const repoByProject = new Map<string, Set<string>>();
            for (const skill of skills) {
                if (skill.source !== 'repo' || !skill.project) continue;
                const names = repoByProject.get(skill.project) ?? new Set<string>();
                names.add(skill.name);
                repoByProject.set(skill.project, names);
            }
            const usage = new Map<string, Set<string>>();
            const add = (key: string, who: string) => {
                const set = usage.get(key) ?? new Set<string>();
                set.add(who);
                usage.set(key, set);
            };
            for (const project of projects) {
                if (!existsSync(project.path)) continue;
                const repoNames = repoByProject.get(project.name) ?? new Set<string>();
                const agents = server.services.agents.list({ name: project.name, path: project.path });
                for (const agent of agents) {
                    for (const name of agent.skills) {
                        if (repoNames.has(name)) add(`repo\0${project.name}\0${name}`, `${project.name}/${agent.name}`);
                        else add(`shared\0\0${name}`, `${project.name}/${agent.name}`);
                    }
                }
            }
            const withUsage = (skill: Skill): Skill => {
                const key =
                    skill.source === 'repo' ? `repo\0${skill.project ?? ''}\0${skill.name}` : `shared\0\0${skill.name}`;
                return { ...skill, usedBy: [...(usage.get(key) ?? [])].sort() };
            };
            const shared = skills.filter((skill) => skill.source === 'shared').map(withUsage);
            const repo = skills.filter((skill) => skill.source === 'repo').map(withUsage);
            return successResponse(context, HttpStatusCode.Ok, 'Skills listed', { shared, repo });
        } catch (error) {
            return serverErrorResponse(context, '[SkillsHttpService][List]', error);
        }
    }

    return { registerSkillRoutes };
}
