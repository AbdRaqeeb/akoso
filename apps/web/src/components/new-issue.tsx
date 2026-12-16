import { useEffect, useState } from 'react';
import { COLUMNS, PRIORITIES } from '@/lib/format';
import { useAgents, useCreateIssue } from '@/lib/hooks';
import type { IssueStatus } from '@/lib/types';
import { Button, Dialog, Field, Input, Select, Textarea } from './ui';

/** Create an issue. On a phone this is a bottom sheet. */
export function NewIssueDialog({
    open,
    onOpenChange,
    status,
    project,
    projects,
}: {
    open: boolean;
    onOpenChange: (o: boolean) => void;
    status: IssueStatus;
    project?: string;
    projects: string[];
}) {
    const create = useCreateIssue();
    const [title, setTitle] = useState('');
    const [body, setBody] = useState('');
    const [target, setTarget] = useState(project ?? projects[0] ?? '');
    const [column, setColumn] = useState<IssueStatus>(status);
    const [priority, setPriority] = useState('2');
    const [labels, setLabels] = useState('');
    const [assignee, setAssignee] = useState('');
    const agentsQuery = useAgents(target || undefined);

    useEffect(() => {
        if (!open) return;
        setColumn(status);
        setTarget(project ?? projects[0] ?? '');
        setAssignee('');
    }, [open, status, project, projects]);

    const reset = () => {
        setTitle('');
        setBody('');
        setLabels('');
        setPriority('2');
        setAssignee('');
    };

    const submit = (again: boolean) => {
        if (!title.trim() || !target) return;
        create.mutate(
            {
                project: target,
                input: {
                    title: title.trim(),
                    body: body.trim() || undefined,
                    status: column,
                    priority: Number(priority),
                    labels: labels
                        .split(',')
                        .map((l) => l.trim())
                        .filter(Boolean),
                    assignee: assignee || undefined,
                },
            },
            {
                onSuccess: () => {
                    reset();
                    if (!again) onOpenChange(false);
                },
            }
        );
    };

    return (
        <Dialog
            open={open}
            onOpenChange={onOpenChange}
            title='New issue'
            footer={
                <>
                    <Button variant='ghost' onClick={() => submit(true)} disabled={!title.trim()} className='mr-auto'>
                        Create and add another
                    </Button>
                    <Button
                        variant='primary'
                        busy={create.isPending}
                        disabled={!title.trim() || !target}
                        onClick={() => submit(false)}
                    >
                        Create
                    </Button>
                </>
            }
        >
            <form
                className='space-y-4'
                onSubmit={(e) => {
                    e.preventDefault();
                    submit(false);
                }}
            >
                <Field label='Title'>
                    <Input
                        autoFocus
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        placeholder='What needs doing?'
                    />
                </Field>
                <Field label='Details' hint='Markdown. Agents read this as the brief.'>
                    <Textarea rows={5} value={body} onChange={(e) => setBody(e.target.value)} />
                </Field>
                <div className='grid grid-cols-2 gap-3'>
                    {!project && projects.length > 1 && (
                        <Field label='Project'>
                            <Select
                                value={target}
                                onChange={(value) => {
                                    setTarget(value);
                                    setAssignee('');
                                }}
                            >
                                {projects.map((p) => (
                                    <option key={p}>{p}</option>
                                ))}
                            </Select>
                        </Field>
                    )}
                    <Field label='Column'>
                        <Select value={column} onChange={(v) => setColumn(v as IssueStatus)}>
                            {COLUMNS.filter((c) => c.status !== 'done').map((c) => (
                                <option key={c.status} value={c.status}>
                                    {c.label}
                                </option>
                            ))}
                        </Select>
                    </Field>
                    <Field label='Priority'>
                        <Select value={priority} onChange={setPriority}>
                            {PRIORITIES.map((p, i) => (
                                <option key={p} value={i}>
                                    {p}
                                </option>
                            ))}
                        </Select>
                    </Field>
                    <Field label='Labels' hint='Comma separated'>
                        <Input value={labels} onChange={(e) => setLabels(e.target.value)} />
                    </Field>
                    <Field label='Agent' hint='Optional'>
                        <Select value={assignee} onChange={setAssignee} aria-label='Assignee'>
                            <option value=''>Any agent</option>
                            {(agentsQuery.data ?? []).map((agent) => (
                                <option key={agent.name} value={agent.name}>
                                    {agent.name} · {agent.role}
                                    {agent.paused ? ' (paused)' : ''}
                                </option>
                            ))}
                        </Select>
                    </Field>
                </div>
                <button type='submit' hidden />
            </form>
        </Dialog>
    );
}
