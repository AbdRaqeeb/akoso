import { describe, expect, test } from 'bun:test';
import { filterRepoSkillsByProject, groupRepoSkills, skillSourceLabel } from '../src/lib/skills';
import type { Skill } from '../src/lib/types';

const skill = (name: string, source: Skill['source'], project?: string): Skill => ({
    name,
    description: `${name} desc`,
    path: `/skills/${name}`,
    source,
    ...(project ? { project } : {}),
});

describe('web skills helpers', () => {
    const repoSkills = [
        skill('zeta', 'repo', 'beta'),
        skill('alpha', 'repo', 'beta'),
        skill('only-app', 'repo', 'app'),
    ];

    test('filters repo skills by project and groups them alphabetically', () => {
        expect(filterRepoSkillsByProject(repoSkills, '')).toEqual(repoSkills);
        expect(filterRepoSkillsByProject(repoSkills, 'app').map((s) => s.name)).toEqual(['only-app']);
        expect(groupRepoSkills(repoSkills)).toEqual([
            { project: 'app', skills: [skill('only-app', 'repo', 'app')] },
            {
                project: 'beta',
                skills: [skill('alpha', 'repo', 'beta'), skill('zeta', 'repo', 'beta')],
            },
        ]);
        expect(groupRepoSkills([])).toEqual([]);
    });

    test('labels shared versus repo sources', () => {
        expect(skillSourceLabel(skill('shared-one', 'shared'))).toBe('shared');
        expect(skillSourceLabel(skill('repo-one', 'repo', 'alpha'))).toBe('repo · alpha');
    });
});
