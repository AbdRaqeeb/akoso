/** Pure helpers for the read-only Skills page. */

import type { Skill } from './types';

/** Filter repo skills to one project (empty means all). */
export function filterRepoSkillsByProject(skills: Skill[], project: string): Skill[] {
    const wanted = project.trim();
    if (!wanted) return skills;
    return skills.filter((skill) => skill.project === wanted);
}

/** Group repo skills by project name, alphabetically, skills sorted by name. */
export function groupRepoSkills(skills: Skill[]): { project: string; skills: Skill[] }[] {
    const groups = new Map<string, Skill[]>();
    for (const skill of skills) {
        const project = skill.project ?? '';
        const list = groups.get(project) ?? [];
        list.push(skill);
        groups.set(project, list);
    }
    return [...groups.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([project, list]) => ({
            project,
            skills: [...list].sort((a, b) => a.name.localeCompare(b.name)),
        }));
}

/** Human label for where a skill came from. */
export function skillSourceLabel(skill: Skill): string {
    return skill.source === 'repo' ? `repo · ${skill.project ?? 'project'}` : 'shared';
}
