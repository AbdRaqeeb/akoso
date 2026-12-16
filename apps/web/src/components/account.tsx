/** Your account: the menu under your name, and the dialog to change your name and password. */

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChevronsUpDown, HelpCircle, KeyRound, LogOut, Settings, UserRound } from 'lucide-react';
import { Popover } from 'radix-ui';
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { keys, useMe } from '@/lib/hooks';
import { isInstanceAdmin } from '@/lib/permissions';
import { toast } from '@/lib/toast';
import { Badge, Button, cx, Dialog, Field, Input } from './ui';

export function initials(name: string): string {
    const parts = name
        .trim()
        .split(/[\s@._-]+/)
        .filter(Boolean);
    return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase() || '?';
}

export function Avatar({ size = 'md' }: { size?: 'md' | 'lg' }) {
    const me = useMe();
    return (
        <span
            aria-hidden
            className={cx(
                'flex shrink-0 items-center justify-center rounded-full bg-accent-soft font-semibold text-accent',
                size === 'lg' ? 'size-10 text-sm' : 'size-8 text-xs'
            )}
        >
            {initials(me.data?.name || me.data?.email || '')}
        </span>
    );
}

function Who({ size }: { size?: 'md' | 'lg' }) {
    const me = useMe();
    const admin = isInstanceAdmin(me.data);
    return (
        <div className='flex min-w-0 items-center gap-2.5'>
            <Avatar size={size} />
            <div className='min-w-0 flex-1'>
                <p className='flex items-center gap-1.5 truncate text-[13px] font-medium text-ink'>
                    <span className='truncate'>{me.data?.name || 'Account'}</span>
                    {admin && size === 'lg' && <Badge tone='live'>Admin</Badge>}
                </p>
                <p className='truncate text-xs text-ink-3'>{me.data?.email}</p>
            </div>
        </div>
    );
}

/** Typed as a plain string, like the sidebar's links (these routes are not in the router's type). */
const SETTINGS: string = '/settings';

const itemClass =
    'flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[13px] text-ink-2 outline-none hover:bg-sunken hover:text-ink focus-visible:bg-sunken';

/** Desktop: your name at the bottom of the sidebar opens this menu. */
export function AccountMenu({
    theme,
    help,
    signingOut,
    onSignOut,
}: {
    theme: ReactNode;
    help: string;
    signingOut: boolean;
    onSignOut: () => void;
}) {
    const [open, setOpen] = useState(false);
    const [dialog, setDialog] = useState<null | 'profile' | 'password'>(null);
    const show = (which: 'profile' | 'password') => {
        setOpen(false);
        setDialog(which);
    };
    return (
        <>
            <Popover.Root open={open} onOpenChange={setOpen}>
                <Popover.Trigger asChild>
                    <button
                        type='button'
                        className='flex w-full items-center gap-2 rounded-lg p-1.5 text-left hover:bg-sunken data-[state=open]:bg-sunken'
                        aria-label='Account menu'
                    >
                        <div className='min-w-0 flex-1'>
                            <Who />
                        </div>
                        <ChevronsUpDown className='size-4 shrink-0 text-ink-3' />
                    </button>
                </Popover.Trigger>
                <Popover.Portal>
                    <Popover.Content
                        side='top'
                        align='start'
                        sideOffset={6}
                        className='z-50 w-[264px] rounded-xl border border-line bg-surface p-1.5 shadow-pop outline-none [animation:fade-in_.12s_ease-out]'
                    >
                        <div className='px-2 pt-1.5 pb-2.5'>
                            <Who size='lg' />
                        </div>
                        <div className='border-t border-line pt-1.5'>
                            <button type='button' className={itemClass} onClick={() => show('profile')}>
                                <UserRound className='size-4' />
                                Profile
                            </button>
                            <button type='button' className={itemClass} onClick={() => show('password')}>
                                <KeyRound className='size-4' />
                                Change password
                            </button>
                            <Link to={SETTINGS} className={itemClass} onClick={() => setOpen(false)}>
                                <Settings className='size-4' />
                                Settings
                            </Link>
                            <a
                                href={help}
                                target='_blank'
                                rel='noreferrer'
                                className={itemClass}
                                onClick={() => setOpen(false)}
                            >
                                <HelpCircle className='size-4' />
                                Help for this page
                            </a>
                        </div>
                        <div className='mt-1.5 flex items-center justify-between gap-2 border-t border-line px-2.5 pt-2.5 pb-1'>
                            <span className='text-[13px] text-ink-2'>Theme</span>
                            {theme}
                        </div>
                        <div className='mt-1.5 border-t border-line pt-1.5'>
                            <button
                                type='button'
                                className={cx(itemClass, 'text-bad hover:text-bad')}
                                disabled={signingOut}
                                onClick={onSignOut}
                            >
                                <LogOut className='size-4' />
                                {signingOut ? 'Signing out…' : 'Sign out'}
                            </button>
                        </div>
                    </Popover.Content>
                </Popover.Portal>
            </Popover.Root>
            <AccountDialog
                open={dialog !== null}
                onOpenChange={(o) => !o && setDialog(null)}
                focus={dialog ?? 'profile'}
            />
        </>
    );
}

/** Change your name and password. On phones it also holds the theme and Sign out (`extra`). */
export function AccountDialog({
    open,
    onOpenChange,
    focus = 'profile',
    extra,
    footer,
}: {
    open: boolean;
    onOpenChange: (o: boolean) => void;
    focus?: 'profile' | 'password';
    extra?: ReactNode;
    footer?: ReactNode;
}) {
    return (
        <Dialog open={open} onOpenChange={onOpenChange} title='Your account' footer={footer}>
            <Who size='lg' />
            <div className='mt-4 space-y-5 border-t border-line pt-4'>
                <ProfileForm autoFocus={open && focus === 'profile'} />
                <PasswordForm autoFocus={open && focus === 'password'} />
                {extra}
            </div>
        </Dialog>
    );
}

/** `bare`: without its heading, for the Settings page, which has its own. */
export function ProfileForm({ autoFocus = false, bare = false }: { autoFocus?: boolean; bare?: boolean }) {
    const me = useMe();
    const client = useQueryClient();
    const [name, setName] = useState(me.data?.name ?? '');
    useEffect(() => setName(me.data?.name ?? ''), [me.data?.name]);
    const save = useMutation({
        mutationFn: () => api.updateMe({ name: name.trim() }),
        onSuccess: (user) => {
            client.setQueryData(keys.me, user);
            toast('Name saved');
        },
        onError: (error) => toast(error instanceof Error ? error.message : 'Could not save your name.', true),
    });
    const changed = name.trim() !== (me.data?.name ?? '') && name.trim().length > 0;
    const submit = (e: FormEvent) => {
        e.preventDefault();
        if (changed) save.mutate();
    };
    return (
        <form onSubmit={submit} className='space-y-3'>
            {!bare && <h3 className='text-sm font-semibold text-ink'>Profile</h3>}
            <Field label='Name'>
                <Input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={100}
                    autoComplete='name'
                    autoFocus={autoFocus}
                />
            </Field>
            <Field label='Email' hint='To use a different email, ask an instance admin.'>
                <Input value={me.data?.email ?? ''} readOnly disabled />
            </Field>
            <div className='flex justify-end'>
                <Button type='submit' size='sm' disabled={!changed} busy={save.isPending}>
                    Save name
                </Button>
            </div>
        </form>
    );
}

export function PasswordForm({ autoFocus = false, bare = false }: { autoFocus?: boolean; bare?: boolean }) {
    const [current, setCurrent] = useState('');
    const [next, setNext] = useState('');
    const [confirm, setConfirm] = useState('');
    const [error, setError] = useState('');
    const change = useMutation({
        mutationFn: () => api.changePassword({ currentPassword: current, newPassword: next }),
        onSuccess: () => {
            setCurrent('');
            setNext('');
            setConfirm('');
            setError('');
            toast('Password changed. Your other sessions were signed out.');
        },
        onError: (e) => setError(e instanceof Error ? e.message : 'Could not change your password.'),
    });
    const submit = (e: FormEvent) => {
        e.preventDefault();
        if (next.length < 8) return setError('The new password needs at least 8 characters.');
        if (next !== confirm) return setError('The new passwords do not match.');
        setError('');
        change.mutate();
    };
    return (
        <form onSubmit={submit} className={cx('space-y-3', !bare && 'border-t border-line pt-4')}>
            {!bare && <h3 className='text-sm font-semibold text-ink'>Password</h3>}
            <Field label='Current password'>
                <Input
                    type='password'
                    value={current}
                    onChange={(e) => setCurrent(e.target.value)}
                    autoComplete='current-password'
                    autoFocus={autoFocus}
                    required
                />
            </Field>
            <Field label='New password' hint='At least 8 characters.'>
                <Input
                    type='password'
                    value={next}
                    onChange={(e) => setNext(e.target.value)}
                    autoComplete='new-password'
                    minLength={8}
                    maxLength={128}
                    required
                />
            </Field>
            <Field label='Repeat new password'>
                <Input
                    type='password'
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                    autoComplete='new-password'
                    required
                />
            </Field>
            {error && (
                <p role='alert' className='text-[13px] text-bad'>
                    {error}
                </p>
            )}
            <div className='flex justify-end'>
                <Button type='submit' size='sm' busy={change.isPending}>
                    Change password
                </Button>
            </div>
        </form>
    );
}
