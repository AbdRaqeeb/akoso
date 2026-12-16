/** Skills page: read-only list of the shared SKILL.md library and per-project repo skills. */

import { BookOpen } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Badge, Empty, Field, Select, Skeleton } from '@/components/ui';
import { useProjects, useSkills } from '@/lib/hooks';
import { filterRepoSkillsByProject, groupRepoSkills, skillSourceLabel } from '@/lib/skills';
import type { Skill } from '@/lib/types';

function SkillCard({ skill }: { skill: Skill }) {
    const usedBy = skill.usedBy ?? [];
    return (
        <li className='min-w-0 rounded-2xl border border-line bg-surface p-4 sm:p-5'>
            <div className='flex min-w-0 flex-wrap items-center gap-2'>
                <h3 className='min-w-0 font-mono text-sm font-semibold text-ink [overflow-wrap:anywhere]'>
                    {skill.name}
                </h3>
                <Badge tone={skill.source === 'repo' ? 'merge' : 'idle'}>{skillSourceLabel(skill)}</Badge>
                {skill.overriddenBy?.length ? (
                    <Badge tone='idle'>overridden in {skill.overriddenBy.join(', ')}</Badge>
                ) : null}
            </div>
            {skill.description ? (
                <p className='mt-1.5 text-sm text-ink-2 [overflow-wrap:anywhere]'>{skill.description}</p>
            ) : (
                <p className='mt-1.5 text-[13px] text-ink-3'>No description in SKILL.md.</p>
            )}
            <p className='mt-2 min-w-0 truncate font-mono text-xs text-ink-3' title={skill.path}>
                {skill.path}
            </p>
            <p className='mt-2 flex flex-wrap items-center gap-1.5 text-[13px]'>
                <span className='text-ink-3'>Used by</span>
                {usedBy.length ? (
                    usedBy.map((agent) => (
                        <Badge key={agent} tone='idle'>
                            {agent}
                        </Badge>
                    ))
                ) : (
                    <span className='text-ink-3'>No agent yet</span>
                )}
            </p>
        </li>
    );
}

function SkillList({ skills }: { skills: Skill[] }) {
    return (
        <ul className='space-y-3'>
            {skills.map((skill) => (
                <SkillCard key={`${skill.source}-${skill.project ?? ''}-${skill.name}`} skill={skill} />
            ))}
        </ul>
    );
}

export function SkillsPage() {
    const projects = useProjects();
    const [project, setProject] = useState('');
    const query = useSkills(project || undefined);
    const data = query.data;
    const projectNames = useMemo(() => (projects.data ?? []).map((item) => item.name), [projects.data]);
    const shared = data?.shared ?? [];
    const repo = filterRepoSkillsByProject(data?.repo ?? [], project);
    const groups = groupRepoSkills(repo);
    const empty = shared.length === 0 && repo.length === 0;

    return (
        <div className='mx-auto w-full max-w-4xl px-4 py-6 md:px-6 md:py-8'>
            <header className='mb-5'>
                <h1 className='text-[26px] font-semibold tracking-[-0.02em] text-ink'>Skills</h1>
                <p className='mt-1 text-sm text-ink-2'>
                    SKILL.md folders in the shared library and each repo&apos;s{' '}
                    <code className='font-mono text-[13px]'>.akoso/skills/</code>. An agent&apos;s{' '}
                    <code className='font-mono text-[13px]'>skills[]</code> are synced into its working directory for
                    the duration of a run.
                </p>
            </header>

            <div className='mb-5 max-w-xs'>
                <Field label='Project'>
                    <Select value={project} onChange={setProject} aria-label='Filter by project' className='h-9'>
                        <option value=''>All projects</option>
                        {projectNames.map((name) => (
                            <option key={name} value={name}>
                                {name}
                            </option>
                        ))}
                    </Select>
                </Field>
            </div>

            {query.isLoading && <Skeleton className='h-40' />}
            {query.error && (
                <p className='rounded-2xl border border-line bg-surface px-5 py-4 text-sm text-bad'>
                    Could not load skills: {query.error.message}
                </p>
            )}
            {!query.isLoading && !query.error && empty && (
                <Empty icon={<BookOpen className='size-7' />} title='No skills yet'>
                    Add one with <code className='font-mono'>akoso skills add &lt;path|git url&gt;</code>, or put a{' '}
                    <code className='font-mono'>SKILL.md</code> folder in{' '}
                    <code className='font-mono'>.akoso/skills/</code>.
                </Empty>
            )}

            {!query.isLoading && !query.error && !empty && (
                <div className='space-y-8'>
                    <section aria-label='Shared skills'>
                        <div className='mb-3 flex flex-wrap items-center gap-2'>
                            <h2 className='text-[15px] font-semibold text-ink'>Shared library</h2>
                            <span className='tnum text-[13px] text-ink-3'>{shared.length}</span>
                        </div>
                        {shared.length ? (
                            <SkillList skills={shared} />
                        ) : (
                            <p className='rounded-2xl border border-dashed border-line-strong px-5 py-6 text-center text-sm text-ink-3'>
                                No shared skills yet.
                            </p>
                        )}
                    </section>

                    {groups.map((group) => (
                        <section key={group.project} aria-label={`Repo skills for ${group.project}`}>
                            <div className='mb-3 flex flex-wrap items-center gap-2'>
                                <h2 className='min-w-0 text-[15px] font-semibold text-ink [overflow-wrap:anywhere]'>
                                    Repo skills · {group.project || 'unassigned'}
                                </h2>
                                <span className='tnum text-[13px] text-ink-3'>{group.skills.length}</span>
                            </div>
                            <SkillList skills={group.skills} />
                        </section>
                    ))}
                </div>
            )}
        </div>
    );
}
