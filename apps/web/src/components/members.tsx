/** Project Members tab: list members, and let owners add, change roles and remove people. */

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { UserPlus } from 'lucide-react';
import { useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { keys, useProjectPermissions } from '@/lib/hooks';
import { toast } from '@/lib/toast';
import { PROJECT_ROLES, type ProjectMember, type ProjectRole } from '@/lib/types';
import { CopyField } from './copy';
import { Badge, Button, Dialog, Field, Input, Select, Skeleton } from './ui';

const ROLE_HINT: Record<ProjectRole, string> = {
    owner: 'Everything, including members and settings',
    member: 'Run, edit, move and comment',
    viewer: 'Read only',
};

const roleTone = (role: ProjectRole) => (role === 'owner' ? 'live' : role === 'viewer' ? 'idle' : 'merge');

type AddResult = { added: true } | { added: false; email: string; inviteUrl: string };

export function MembersTab({ project }: { project: string }) {
    const access = useProjectPermissions(project);
    const client = useQueryClient();
    const [email, setEmail] = useState('');
    const [role, setRole] = useState<ProjectRole>('member');
    const [inviteLink, setInviteLink] = useState<{ email: string; url: string } | null>(null);
    const [pendingRemove, setPendingRemove] = useState<ProjectMember | null>(null);
    const canManage = access.can('manage_members');

    const add = useMutation<AddResult, Error, { email: string; role: ProjectRole }>({
        mutationFn: async ({ email: target, role: chosen }) => {
            try {
                await api.addMember(project, { email: target, role: chosen });
                return { added: true };
            } catch (error) {
                if (error instanceof ApiError && error.status === 404) {
                    if (!access.isAdmin) {
                        throw new ApiError(
                            `No account exists for ${target}. Ask an instance admin to invite them first.`,
                            404
                        );
                    }
                    const invite = await api.createInvite({ email: target });
                    return { added: false, email: target, inviteUrl: invite.url };
                }
                throw error;
            }
        },
        onSuccess: (result) => {
            void client.invalidateQueries({ queryKey: keys.members(project) });
            if (result.added) {
                toast('Member added');
                setEmail('');
                setInviteLink(null);
            } else {
                setEmail('');
                setInviteLink({ email: result.email, url: result.inviteUrl });
                void client.invalidateQueries({ queryKey: keys.invites });
            }
        },
        onError: (error) => toast(error.message, true),
    });

    const update = useMutation({
        mutationFn: ({ userId, role: next }: { userId: string; role: ProjectRole }) =>
            api.updateMember(project, userId, next),
        onSuccess: () => {
            toast('Role updated');
            void client.invalidateQueries({ queryKey: keys.members(project) });
        },
        onError: (error) => toast(error.message, true),
    });

    const remove = useMutation({
        mutationFn: (userId: string) => api.removeMember(project, userId),
        onSuccess: () => {
            toast('Member removed');
            setPendingRemove(null);
            void client.invalidateQueries({ queryKey: keys.members(project) });
        },
        onError: (error) => toast(error.message, true),
    });

    if (access.loading) return <Skeleton className='h-40' />;
    if (access.error) {
        return (
            <p className='rounded-2xl border border-line bg-surface px-5 py-4 text-sm text-bad'>
                {access.error.message}
            </p>
        );
    }

    return (
        <div className='space-y-5'>
            <section className='rounded-2xl border border-line bg-surface p-5'>
                <div className='flex flex-wrap items-center gap-2'>
                    <h2 className='text-[15px] font-semibold text-ink'>Members</h2>
                    <span className='tnum text-[13px] text-ink-3'>{access.members.length}</span>
                </div>
                <p className='mt-1 text-sm text-ink-3'>
                    Owners manage members and settings. Members run and edit. Viewers can only read.
                </p>
                <ul className='mt-3 divide-y divide-line'>
                    {access.members.map((member) => {
                        const isMe = member.userId === access.user?.id;
                        return (
                            <li key={member.userId} className='flex flex-wrap items-center gap-2 py-3'>
                                <div className='min-w-0 flex-1 basis-44'>
                                    <p className='truncate text-sm font-medium text-ink'>
                                        {member.name || member.email || member.userId}
                                        {isMe && <span className='ml-1 text-xs font-normal text-ink-3'>(you)</span>}
                                    </p>
                                    {member.email && <p className='truncate text-xs text-ink-3'>{member.email}</p>}
                                </div>
                                {canManage ? (
                                    <Select
                                        value={member.role}
                                        onChange={(value) =>
                                            update.mutate({ userId: member.userId, role: value as ProjectRole })
                                        }
                                        aria-label={`Role for ${member.email ?? member.name ?? member.userId}`}
                                        className='h-9 w-28'
                                        disabled={update.isPending}
                                    >
                                        {PROJECT_ROLES.map((option) => (
                                            <option key={option} value={option}>
                                                {option}
                                            </option>
                                        ))}
                                    </Select>
                                ) : (
                                    <Badge tone={roleTone(member.role)}>{member.role}</Badge>
                                )}
                                {canManage && !isMe && (
                                    <Button
                                        size='sm'
                                        variant='danger'
                                        onClick={() => setPendingRemove(member)}
                                        className='h-9'
                                    >
                                        Remove
                                    </Button>
                                )}
                            </li>
                        );
                    })}
                    {access.members.length === 0 && (
                        <li className='py-3 text-sm text-ink-3'>No one is a member of this project yet.</li>
                    )}
                </ul>
            </section>

            {canManage && (
                <section className='rounded-2xl border border-line bg-surface p-5'>
                    <h2 className='text-[15px] font-semibold text-ink'>Add a person</h2>
                    <p className='mt-1 text-sm text-ink-3'>
                        Use the email they signed up with. If they do not have an account yet, an instance admin can
                        send them an invite.
                    </p>
                    <form
                        className='mt-4 grid gap-2 sm:grid-cols-[minmax(0,1fr)_150px_auto] sm:items-end'
                        onSubmit={(e) => {
                            e.preventDefault();
                            if (!email.trim()) return;
                            add.mutate({ email: email.trim(), role });
                        }}
                    >
                        <Field label='Email'>
                            <Input
                                type='email'
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                                placeholder='person@example.com'
                                required
                            />
                        </Field>
                        <Field label='Role'>
                            <Select value={role} onChange={(v) => setRole(v as ProjectRole)}>
                                {PROJECT_ROLES.map((option) => (
                                    <option key={option} value={option}>
                                        {option} — {ROLE_HINT[option]}
                                    </option>
                                ))}
                            </Select>
                        </Field>
                        <Button
                            type='submit'
                            variant='primary'
                            icon={<UserPlus className='size-4' />}
                            busy={add.isPending}
                            disabled={!email.trim()}
                            className='h-10'
                        >
                            Add
                        </Button>
                    </form>
                    {inviteLink && (
                        <div className='mt-4 rounded-xl border border-line bg-sunken p-3'>
                            <p className='text-[13px] font-medium text-ink'>
                                No account for {inviteLink.email} yet — invite created
                            </p>
                            <p className='mt-1 text-xs text-ink-3'>
                                Copy this one-time link and send it to them. Once they accept it, add them to this
                                project with the role you want.
                            </p>
                            <div className='mt-2'>
                                <CopyField value={inviteLink.url} label='Invite link' />
                            </div>
                        </div>
                    )}
                </section>
            )}

            <Dialog
                open={pendingRemove !== null}
                onOpenChange={(open) => !open && setPendingRemove(null)}
                title='Remove member'
                description={
                    pendingRemove
                        ? `Remove ${pendingRemove.name || pendingRemove.email || pendingRemove.userId} from ${project}?`
                        : undefined
                }
                footer={
                    <>
                        <Button variant='ghost' onClick={() => setPendingRemove(null)}>
                            Cancel
                        </Button>
                        <Button
                            variant='danger'
                            busy={remove.isPending}
                            onClick={() => pendingRemove && remove.mutate(pendingRemove.userId)}
                        >
                            Remove
                        </Button>
                    </>
                }
            >
                <p className='text-sm text-ink-2'>
                    They will lose access to this project. Their account and other projects stay as they are.
                </p>
            </Dialog>
        </div>
    );
}
