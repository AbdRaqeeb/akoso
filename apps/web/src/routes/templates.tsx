/** Templates page: browse the global template library and import/export project team templates. */

import { useMutation } from '@tanstack/react-query';
import { Copy, Download, FileJson, LayoutTemplate, Save, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { Badge, Button, Empty, Field, Input, Select, Skeleton, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import {
    useImportLibraryTemplate,
    useImportProjectTemplate,
    useMe,
    useProjectPermissionsMap,
    useProjects,
    useSaveTemplate,
    useTemplates,
} from '@/lib/hooks';
import { isInstanceAdmin } from '@/lib/permissions';
import { parseTemplateText, templateCardMeta, templateFileName, templateJson } from '@/lib/templates';
import { toast } from '@/lib/toast';
import type { ProjectTemplate } from '@/lib/types';

async function copyText(text: string): Promise<void> {
    try {
        await navigator.clipboard.writeText(text);
        toast('Copied template JSON');
    } catch {
        toast('Could not copy; select the text and copy it manually.', true);
    }
}

function downloadJson(project: string, text: string): void {
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = templateFileName(project);
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
}

export function TemplatesPage() {
    const projects = useProjects();
    const names = (projects.data ?? []).map((project) => project.name);
    const [selected, setSelected] = useState('');
    const active = selected || names[0] || '';
    const permissions = useProjectPermissionsMap(names);
    const me = useMe();
    const admin = isInstanceAdmin(me.data);
    const canManage = Boolean(active) && permissions.can(active, 'settings');

    const library = useTemplates();
    const importLibrary = useImportLibraryTemplate();
    const importProject = useImportProjectTemplate();
    const saveTemplate = useSaveTemplate();
    const exportTemplate = useMutation({
        mutationFn: (project: string) => api.projectTemplate(project),
        onSuccess: (template) => toast(`Exported template for ${active}`),
        onError: (error) => toast(error.message, true),
    });

    const [exported, setExported] = useState<{ project: string; template: ProjectTemplate } | null>(null);
    const [jsonText, setJsonText] = useState('');
    const [pickedFile, setPickedFile] = useState('');
    const [saveName, setSaveName] = useState('');
    const fileInput = useRef<HTMLInputElement>(null);

    const busyImport =
        importLibrary.isPending || importProject.isPending || exportTemplate.isPending || saveTemplate.isPending;
    const templateCount = library.data?.length ?? 0;

    const doExport = () => {
        if (!active || !canManage) return;
        exportTemplate.mutate(active, {
            onSuccess: (template) => setExported({ project: active, template }),
        });
    };

    const doImportJson = () => {
        if (!active || !canManage) return;
        let parsed: unknown;
        try {
            parsed = parseTemplateText(jsonText);
        } catch (error) {
            toast(error instanceof Error ? error.message : 'That template file is invalid.', true);
            return;
        }
        importProject.mutate(
            { project: active, template: parsed },
            {
                onSuccess: () => {
                    setJsonText('');
                    setPickedFile('');
                    if (fileInput.current) fileInput.current.value = '';
                },
            }
        );
    };

    const pickFile = async (file: File | undefined) => {
        if (!file) return;
        try {
            const text = await file.text();
            setJsonText(text);
            setPickedFile(file.name);
        } catch (error) {
            toast(error instanceof Error ? error.message : 'Could not read that file.', true);
        }
    };

    const doSave = () => {
        const name = saveName.trim();
        if (!active || !admin || !name) return;
        saveTemplate.mutate({ name, project: active }, { onSuccess: () => setSaveName('') });
    };

    return (
        <div className='mx-auto w-full max-w-4xl px-4 py-6 md:px-6 md:py-8'>
            <header className='mb-5'>
                <h1 className='text-[26px] font-semibold tracking-[-0.02em] text-ink'>Templates</h1>
                <p className='mt-1 text-sm text-ink-2'>
                    Share a project&apos;s team: agents, skills, routines, policy and budgets. Secrets are never
                    exported or imported; routines get fresh webhook secrets on import.
                </p>
            </header>

            {!projects.isLoading && names.length === 0 ? (
                <Empty icon={<LayoutTemplate className='size-7' />} title='No projects yet'>
                    Register a project with <code className='font-mono'>akoso init</code> to import or export templates.
                </Empty>
            ) : (
                <div className='space-y-8'>
                    <section
                        aria-label='Target project'
                        className='rounded-2xl border border-line bg-surface p-4 sm:p-5'
                    >
                        <div className='max-w-sm'>
                            <Field
                                label='Target project'
                                hint={
                                    active && !permissions.loading && !canManage
                                        ? 'Importing and exporting needs project settings (owner or admin).'
                                        : 'Library imports, pasted JSON and exports apply to this project.'
                                }
                            >
                                <Select
                                    value={active}
                                    onChange={setSelected}
                                    aria-label='Target project'
                                    disabled={names.length === 0}
                                    className='h-10'
                                >
                                    {names.length === 0 && <option value=''>Loading…</option>}
                                    {names.map((name) => (
                                        <option key={name} value={name}>
                                            {name}
                                        </option>
                                    ))}
                                </Select>
                            </Field>
                        </div>
                    </section>

                    <section aria-label='Template library'>
                        <div className='mb-3 flex flex-wrap items-center gap-2'>
                            <h2 className='text-[15px] font-semibold text-ink'>Template library</h2>
                            <span className='tnum text-[13px] text-ink-3'>{templateCount}</span>
                        </div>
                        {library.isLoading && <Skeleton className='h-28' />}
                        {library.error && (
                            <p className='rounded-2xl border border-line bg-surface px-5 py-4 text-sm text-bad'>
                                Could not load templates: {library.error.message}
                            </p>
                        )}
                        {!library.isLoading && !library.error && templateCount === 0 && (
                            <Empty icon={<FileJson className='size-7' />} title='No templates in the library yet'>
                                Save a project template to <code className='font-mono'>&lt;config&gt;/templates/</code>{' '}
                                or export one with{' '}
                                <code className='font-mono'>
                                    akoso template export -p {active || 'project'} &gt; team.json
                                </code>
                                .
                            </Empty>
                        )}
                        {!library.isLoading && !library.error && templateCount > 0 && (
                            <ul className='space-y-3'>
                                {(library.data ?? []).map((summary) => {
                                    const importing =
                                        importLibrary.isPending && importLibrary.variables?.name === summary.name;
                                    return (
                                        <li
                                            key={summary.name}
                                            className='flex min-w-0 flex-wrap items-center gap-3 rounded-2xl border border-line bg-surface p-4 sm:p-5'
                                        >
                                            <div className='min-w-0 flex-1'>
                                                <div className='flex min-w-0 flex-wrap items-center gap-2'>
                                                    <FileJson className='size-4 shrink-0 text-ink-3' />
                                                    <h3 className='min-w-0 font-mono text-sm font-semibold text-ink [overflow-wrap:anywhere]'>
                                                        {summary.name}
                                                    </h3>
                                                    <Badge tone='idle'>v{summary.version}</Badge>
                                                </div>
                                                <p className='mt-1.5 text-[13px] text-ink-2 [overflow-wrap:anywhere]'>
                                                    {templateCardMeta(summary)}
                                                </p>
                                            </div>
                                            <Button
                                                size='sm'
                                                variant='secondary'
                                                icon={<Upload className='size-3.5' />}
                                                busy={importing}
                                                disabled={!active || !canManage || busyImport}
                                                onClick={() =>
                                                    importLibrary.mutate({ name: summary.name, project: active })
                                                }
                                            >
                                                Import
                                            </Button>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                    </section>

                    <section
                        aria-label='Import from file or JSON'
                        className='rounded-2xl border border-line bg-surface p-4 sm:p-5'
                    >
                        <h2 className='text-[15px] font-semibold text-ink'>Import from a file or JSON</h2>
                        <p className='mt-1 text-sm text-ink-2'>
                            Choose a <code className='font-mono text-[13px]'>.json</code> template or paste its
                            contents, then import it into {active ? <strong>{active}</strong> : 'the target project'}.
                            Existing agents, skills, routines, policy and budgets are replaced by name.
                        </p>
                        <div className='mt-4 flex flex-wrap items-center gap-2'>
                            <input
                                ref={fileInput}
                                type='file'
                                accept='.json,application/json'
                                aria-label='Choose template file'
                                onChange={(event) => void pickFile(event.target.files?.[0])}
                                className='min-w-0 max-w-full text-sm text-ink-2 file:mr-3 file:h-9 file:rounded-lg file:border file:border-line-strong file:bg-surface file:px-3 file:text-sm file:text-ink'
                            />
                            {pickedFile && <Badge tone='merge'>{pickedFile}</Badge>}
                        </div>
                        <Field label='Template JSON'>
                            <Textarea
                                rows={10}
                                value={jsonText}
                                onChange={(event) => setJsonText(event.target.value)}
                                placeholder='{ "version": 1, "agents": [], "skills": [], "routines": [], "policy": {}, "budgets": [] }'
                                className='mt-2 font-mono text-xs'
                                spellCheck={false}
                            />
                        </Field>
                        <div className='mt-3 flex flex-wrap items-center gap-2'>
                            <Button
                                variant='primary'
                                icon={<Upload className='size-4' />}
                                busy={importProject.isPending}
                                disabled={!active || !canManage || !jsonText.trim() || busyImport}
                                onClick={doImportJson}
                            >
                                Import JSON
                            </Button>
                            {jsonText && (
                                <Button
                                    variant='ghost'
                                    onClick={() => {
                                        setJsonText('');
                                        setPickedFile('');
                                        if (fileInput.current) fileInput.current.value = '';
                                    }}
                                >
                                    Clear
                                </Button>
                            )}
                        </div>
                    </section>

                    <section
                        aria-label='Export current project'
                        className='rounded-2xl border border-line bg-surface p-4 sm:p-5'
                    >
                        <h2 className='text-[15px] font-semibold text-ink'>Export current project</h2>
                        <p className='mt-1 text-sm text-ink-2'>
                            Download or copy {active ? <strong>{active}</strong> : 'the project'} as a secret-free
                            template. Project budgets target the destination project on import; agent budgets stay
                            attached to the same agent names.
                        </p>
                        <div className='mt-3 flex flex-wrap items-center gap-2'>
                            <Button
                                variant='secondary'
                                icon={<Download className='size-4' />}
                                busy={exportTemplate.isPending}
                                disabled={!active || !canManage || busyImport}
                                onClick={doExport}
                            >
                                Export JSON
                            </Button>
                            {!permissions.loading && active && !canManage && (
                                <span className='text-[13px] text-ink-3'>Owner or admin permission required.</span>
                            )}
                        </div>
                        {exported && (
                            <div className='mt-4 space-y-2'>
                                <div className='flex flex-wrap items-center gap-2'>
                                    <Badge tone='idle'>{exported.project}</Badge>
                                    <div className='ml-auto flex flex-wrap gap-2'>
                                        <Button
                                            size='sm'
                                            icon={<Copy className='size-3.5' />}
                                            onClick={() => void copyText(templateJson(exported.template))}
                                        >
                                            Copy
                                        </Button>
                                        <Button
                                            size='sm'
                                            icon={<Download className='size-3.5' />}
                                            onClick={() =>
                                                downloadJson(exported.project, templateJson(exported.template))
                                            }
                                        >
                                            Download {templateFileName(exported.project)}
                                        </Button>
                                    </div>
                                </div>
                                <Textarea
                                    rows={12}
                                    readOnly
                                    value={templateJson(exported.template)}
                                    aria-label='Exported template JSON'
                                    className='font-mono text-xs'
                                    spellCheck={false}
                                />
                            </div>
                        )}

                        {admin && active && (
                            <div className='mt-5 border-t border-line pt-4'>
                                <h3 className='text-sm font-semibold text-ink'>Save as a library template</h3>
                                <p className='mt-1 text-[13px] text-ink-2'>
                                    Admins can store this project&apos;s template in the global library for other
                                    projects.
                                </p>
                                <div className='mt-2 flex flex-wrap items-end gap-2'>
                                    <div className='min-w-[200px] flex-1'>
                                        <Field label='Template name'>
                                            <Input
                                                value={saveName}
                                                onChange={(event) => setSaveName(event.target.value)}
                                                placeholder='team-starter'
                                                className='font-mono'
                                            />
                                        </Field>
                                    </div>
                                    <Button
                                        icon={<Save className='size-4' />}
                                        busy={saveTemplate.isPending}
                                        disabled={!saveName.trim() || busyImport}
                                        onClick={doSave}
                                    >
                                        Save template
                                    </Button>
                                </div>
                            </div>
                        )}
                    </section>
                </div>
            )}
        </div>
    );
}
